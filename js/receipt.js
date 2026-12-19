// 薬局の明細（薬剤情報提供書・お薬手帳シールなど）を写真から読んだ文字を、
// QRコードと同じ形（parseJahis の結果と同じ形）に整える。画面や写真は扱わない。
// 読み取りは間違えることがあるので、ここで作る候補はすべて「要確認」にする。
import { validDate } from './plan.js';
import { toCandidates } from './jahis.js';

export const LOW_CONFIDENCE = 70; // これより低い行は赤く表示する
const MAX_LINES = 500, MAX_LINE = 300, MAX_DRUGS = 64, MAX_OCR_TEXT = 3000;

// ---- 文字の整え方 ----
const JP = '\\u3005\\u3006\\u300c-\\u300f\\u3040-\\u30ff\\u3400-\\u9fff\\uf900-\\ufaff';
// 古い iPhone（iOS 16.3 以前）は正規表現の後読み (?<=…) を読めず、アプリ全体が起動しなくなるため使わない。
const JP_CHAR = new RegExp(`[${JP}]`);
const SPACE_JP = new RegExp(`([${JP}\\d]) (?=[${JP}\\d])`, 'g');
/** 日本語の文字どうし、または数字と日本語の間の空白を除く（数字どうしの間は残す） */
function joinJapanese(s) {
  return s.replace(SPACE_JP, (m, a, offset, str) => (JP_CHAR.test(a) || JP_CHAR.test(str[offset + 2]) ? a : m));
}
const STRENGTH_UNIT = '(?:mg|μg|g|mL|ml|%|単位)';

/** 全角・半角をそろえ、日本語の文字の間に入った空白を除く */
export function normalizeLine(s) {
  return joinJapanese(String(s ?? '').normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/µ/g, 'μ')
    .replace(/[|｜]/g, ' ')
    .replace(/\s+/g, ' ').trim())
    .replace(new RegExp(`(\\d) (?=${STRENGTH_UNIT}(?![A-Za-z]))`, 'g'), '$1')
    .replace(/(\d) (?=[.]?\d)/g, '$1').replace(/(\d[.]) (?=\d)/g, '$1')
    .slice(0, MAX_LINE);
}

// ---- 行の種類 ----
// 患者さんの情報が含まれる行は読み捨てる（結果にも、確認用の原文にも入れない）。
const PATIENT = /様|殿|氏名|患者|生年月日|保険|被保険|住所|性別|年齢|フリガナ|ふりがな/;

const FORMS = ['ドライシロップ', '点眼液', '点鼻液', '吸入液', '外用液', '内用液', '貼付剤', '坐剤', '座剤', '軟膏',
  'クリーム', 'テープ', 'パップ', 'カプセル', 'シロップ', '細粒', '顆粒', '散', '錠', '液', '点眼', '貼付', '吸入'];
const DRUG = new RegExp(
  `^(.{2,60}?(?:${FORMS.join('|')})+剤?(?:[\\d.]+${STRENGTH_UNIT}(?:/[\\d.]*${STRENGTH_UNIT})?)?(?:「[^」]{1,20}」)?)(.*)$`);
const NOT_NAME = /です|ます|ください|ません|ため|ので|。|用法|用量|効能|効果|副作用|注意|説明|服用|飲み|保管|薬品名|薬剤名|お薬の名前|剤形|写真|色|形状/;

const UNIT = '(カプセル|[Cc]ap|CAP|錠|包|袋|mg|mL|ml|μg|g|滴|枚|個|本|噴霧|C(?![a-z]))';
const DAILY = new RegExp(`1日([\\d.]+)${UNIT}`);
const PER_DOSE = new RegExp(`1回([\\d.]+)${UNIT}`);
const PLAIN = new RegExp(`(?:^|[^\\d.日回])([\\d.]+)${UNIT}`);
// 量の表記。前の1文字も含めて一致するので、消すときは dropAmounts で前の文字を残す。
const AMOUNTS = new RegExp(`1[回日][\\d.]+${UNIT}|(?:^|[^\\d.日回])[\\d.]+${UNIT}`, 'g');
const dropAmounts = (t) => t.replace(AMOUNTS, (m) => (/^[\d.]|^1[回日]/.test(m) ? ' ' : m[0] + ' '));
const DAYS = /(\d{1,4})日分/;
const TIMES = /(\d{1,4})回分/;
const TIMES_PER_DAY = /1日(\d{1,2})回/;

// 「〇〇時 1回1錠」の形は、〇〇が読み違えられていても頓服として扱う（例：疼痛時→天痛時）。
const AS_NEEDED = /頓服|屯服|必要時|疼痛時|発熱時|痛い(?:時|とき)|痛む(?:時|とき)|頭痛時|不眠時|眠れない|便秘時|症状時|発作時|吐き気時|かゆい(?:時|とき)|[\u3400-\u9fff]{1,3}時(?= ?1回)/;
const USAGE = new RegExp([
  '1日\\d{1,2}回', '毎食', '[朝昼夕晩]食?(?:直前|直後|前|後|間)', '朝夕', '朝昼夕', '寝る前', 'ねる前', '就寝前', '眠前',
  '起床時', '食前', '食後', '食間', '\\d+日(?:おき|毎|ごと)', '隔日', AS_NEEDED.source,
].join('|'));
const SENTENCE = /です|ません|ましょう|場合|ことがあ|注意|相談|ください/;

const SIZE = { カプセル: 'カプセル', cap: 'カプセル', Cap: 'カプセル', CAP: 'カプセル', C: 'カプセル', 袋: '包', ml: 'mL' };
const unitName = (u) => SIZE[u] ?? u;

function number(s) {
  if (!/^\d{1,6}(?:\.\d{1,5})?$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}
const text5 = (n) => String(Math.round(n * 100000) / 100000);

// ---- 日付 ----
const ERA_START = { 令和: 2018, R: 2018 };
function findDate(t) {
  let m = /(\d{4})[年/.\-](\d{1,2})[月/.\-](\d{1,2})日?/.exec(t);
  let y;
  if (m) y = Number(m[1]);
  else {
    m = /(令和|R)(\d{1,2}|元)[年.](\d{1,2})[月.](\d{1,2})日?/.exec(t);
    if (!m) return null;
    y = ERA_START[m[1]] + (m[2] === '元' ? 1 : Number(m[2]));
    m = [m[0], y, m[3], m[4]];
  }
  const key = `${y}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  return validDate(key) ? key : null;
}

/** 薬の名前の前に付く番号や記号を外す */
function cleanName(s) {
  // 「1 アムロジピン錠」「2 __ 酸化マグネシウム錠」のような通し番号・罫線の読み取りも外す。
  return s.replace(/^(?:(?:Rp\.?\d+|\d{1,2}[.)]?(?![\d.]|mg|g|mL|錠|回|日)|[①-⑳]|[・●○◆■□*※\-_]+)\s*)+/i, '').trim();
}

/** 用法の文から量・日数を除いて、QRの用法と同じような文にする */
function usageText(t) {
  // 表の行がつながって読まれたとき、後ろの説明文（「胃酸をおさえます」など）を含めない
  const hits = [...t.matchAll(new RegExp(USAGE.source + '|' + TIMES_PER_DAY.source + '|' + AMOUNTS.source + '|\\d{1,4}[日回]分', 'g'))];
  if (hits.length) {
    const end = hits[hits.length - 1]; // Array.prototype.at は iOS 15.3 以前にない
    t = t.slice(hits[0].index, end.index + end[0].length);
  }
  return joinJapanese(dropAmounts(t)
    .replace(/\d{1,4}[日回]分/g, ' ')
    .replace(/^(?:用法(?:・用量)?|服用方法|飲み方)[::]?/, '')
    .replace(/[()()[\]【】]/g, ' ')
    .replace(/\s+/g, ' ').trim());
}

/**
 * OCR の行 [{text, confidence}] を parseJahis と同じ形にする。
 * @returns {{version:'OCR', blocks:Array, dateSource:'label'|'guess'|'today', reviewNotes:string[]}}
 */
export function parseReceipt(lines, today) {
  const rows = [];
  for (const raw of (Array.isArray(lines) ? lines : []).slice(0, MAX_LINES)) {
    const text = normalizeLine(typeof raw === 'string' ? raw : raw?.text);
    const confidence = Number.isFinite(raw?.confidence) ? Math.round(raw.confidence) : null;
    if (!text) continue;
    if (PATIENT.test(text)) continue; // 患者情報は一切残さない
    rows.push({ text, confidence });
  }

  // 調剤日：「調剤日」「交付日」の後ろ。なければ日付だけの行。どちらもなければ今日。
  let date = null, dateSource = 'today', pharmacy = null;
  for (const label of [/調剤日|調剤年月日/, /交付日|交付年月日/]) {
    for (const [i, r] of rows.entries()) {
      if (date || !label.test(r.text)) continue;
      const after = r.text.slice(r.text.search(label));
      date = findDate(after) || (rows[i + 1] && findDate(rows[i + 1].text));
      if (date) dateSource = 'label';
    }
  }
  if (!date) {
    for (const r of rows) {
      if (/処方|次回|有効|予約|発行/.test(r.text)) continue;
      const d = findDate(r.text);
      if (d) { date = d; dateSource = 'guess'; break; }
    }
  }
  const notes = [];
  if (!date) { date = today; notes.push('調剤日が読み取れませんでした。今日の日付にしています。'); }
  else if (dateSource === 'guess') notes.push('調剤日の見出しが読めませんでした。日付を確認してください。');
  if (date > today) notes.push('調剤日が今日より後になっています。日付を確認してください。');
  for (const r of rows) {
    const m = /[^\s::\d年月日/.\-]{1,30}薬局(?:[^\s::\d]{0,10}店)?/.exec(r.text);
    if (m && !pharmacy) pharmacy = m[0].slice(0, 60);
  }

  // Rp のまとまり：用法の行が出るまでの薬を一つの組にする。
  const rps = [];
  let group = null; // 用法待ちの組
  let last = null;  // 直前に用法が付いた組
  let lastKind = null;
  const newGroup = () => ({ drugs: [], usage: [], usageLines: [], days: null, times: null, timesLines: [] });

  function close(g) {
    rps.push(g);
    last = g;
    group = null;
  }
  function addAmount(drug, t, line) {
    const d = DAILY.exec(t), p = PER_DOSE.exec(t), plain = PLAIN.exec(t);
    const found = d ? ['daily', d] : p ? ['dose', p] : plain ? ['plain', plain] : null;
    if (!found || drug.amountKind) return false;
    const n = number(found[1][1]);
    if (!n) return false;
    Object.assign(drug, { amountKind: found[0], amountValue: n, unit: unitName(found[1][2]) });
    if (line && !drug.ocrLines.includes(line)) drug.ocrLines.push(line);
    return true;
  }
  function addUsage(g, t, line) {
    const u = usageText(t);
    if (u) g.usage.push(u);
    g.usageLines.push(line);
    addCount(g, t, line);
    // 1回量が用法の行にあるとき：薬が一つだけなら、その薬の量にする
    if (PER_DOSE.test(t) || DAILY.test(t)) {
      const target = g.drugs.filter(d => !d.amountKind);
      if (g.drugs.length === 1 && target.length === 1) addAmount(target[0], t, null);
      else if (target.length) target.forEach(d => d.notes.push('量が読み取れません。'));
    }
  }
  function addCount(g, t, line) {
    const days = DAYS.exec(t), times = TIMES.exec(t);
    if (days && !g.days) g.days = days[1];
    if (times && !g.times) g.times = times[1];
    if ((days || times) && line && !g.usageLines.includes(line) && !g.timesLines.includes(line)) g.timesLines.push(line);
  }

  for (const r of rows) {
    const t = r.text;
    const m = DRUG.exec(t);
    const name = m && cleanName(m[1]);
    const isDrug = m && name.length >= 3 && !NOT_NAME.test(name) && !/^\d/.test(name)
      && !USAGE.test(name) && !/^[\u3040-\u309f]/.test(name) && !/\d[回日]|時/.test(name) && /[\u30a0-\u30ffA-Za-z\u3400-\u9fff]{2}/.test(name);
    if (isDrug) {
      if (rps.reduce((n, g) => n + g.drugs.length, 0) + (group?.drugs.length || 0) >= MAX_DRUGS) break;
      if (!group) group = newGroup();
      const drug = { name, ocrLines: [r], notes: [] };
      group.drugs.push(drug);
      const rest = m[2];
      addAmount(drug, rest, null);
      if (USAGE.test(rest)) { addUsage(group, rest, r); close(group); lastKind = 'usage'; }
      else { addCount(group, rest, null); lastKind = 'drug'; }
      continue;
    }
    const usage = USAGE.test(t) && (!SENTENCE.test(t) || TIMES_PER_DAY.test(t));
    if (usage) {
      if (group) { addUsage(group, t, r); close(group); }
      else if (last && lastKind === 'usage') addUsage(last, t, r); // 2行に分かれた用法
      else continue;
      lastKind = 'usage';
      continue;
    }
    if (DAYS.test(t) || TIMES.test(t)) {
      const g = group || last;
      if (g && (lastKind === 'drug' || lastKind === 'usage' || lastKind === 'count')) {
        addCount(g, t, r);
        lastKind = 'count';
      }
      continue;
    }
    // 量だけの行（「1回1錠」など）は直前の薬に付ける
    if (new RegExp(`^(?:1[回日])?[\\d.]+${UNIT}$`).test(t)) {
      const lastOf = (g) => g?.drugs[g.drugs.length - 1];
      const d = lastOf(group) || (lastKind === 'usage' ? lastOf(last) : null);
      if (d && addAmount(d, t, r)) lastKind = 'amount';
      continue;
    }
    // そのほかの行（説明文など）は使わない
  }
  if (group) close(group);

  const map = new Map();
  rps.forEach((g, i) => {
    const text = g.usage.join(' ');
    const prn = AS_NEEDED.test(text) || (!g.days && !!g.times);
    const formCode = prn ? '3' : '1';
    const perDay = Number(TIMES_PER_DAY.exec(text)?.[1]) || null;
    const quantity = prn ? (g.times ?? '') : (g.days ?? '');
    const quantityUnit = quantity === '' ? '' : prn ? '回分' : '日分';
    const drugs = g.drugs.map(d => {
      const reviewNotes = [...d.notes];
      let amount = null;
      if (d.amountKind) {
        amount = d.amountValue;
        if (!prn && d.amountKind === 'dose') {
          if (perDay) { amount = d.amountValue * perDay; reviewNotes.push(`1回${text5(d.amountValue)}${d.unit}×1日${perDay}回で1日量にしました。量を確認してください。`); }
          else reviewNotes.push('1回量か1日量か確認してください。');
        } else if (!prn && d.amountKind === 'plain' && perDay > 1) {
          reviewNotes.push('記載の量を1日量として読みました。1回量でないか確認してください。');
        } else if (prn && d.amountKind === 'daily') {
          reviewNotes.push('頓服の1回量を確認してください。');
        }
      } else if (!reviewNotes.length) reviewNotes.push('量が読み取れません。');
      if (!text) reviewNotes.push('飲み方が読み取れません。');
      if (!quantity) reviewNotes.push(prn ? '回数（何回分）が読み取れません。' : '日数（何日分）が読み取れません。');
      const ocrLines = [...d.ocrLines, ...g.usageLines, ...g.timesLines]
        .filter((l, j, a) => a.indexOf(l) === j)
        .map(l => ({ text: l.text, confidence: l.confidence }));
      const amountText = amount == null ? '' : text5(amount);
      return {
        name: d.name, amountText, amount, unit: d.unit || '', supplements: [],
        ocrLines, lowConfidence: ocrLines.some(l => l.confidence != null && l.confidence < LOW_CONFIDENCE),
        reviewNotes: [...new Set(reviewNotes)],
      };
    });
    const no = String(i + 1);
    map.set(no, { no, drugs, usage: { text, quantity, quantityUnit, formCode }, usageNotes: [] });
  });

  return {
    version: 'OCR', dateSource, reviewNotes: notes,
    blocks: map.size ? [{ date, pharmacy, rps: map }] : [],
  };
}

const OCR_REASON = '写真から読み取った内容です。明細と見比べてください。';

/** 読み取り結果から登録候補を作る。必ず要確認・未選択にする。 */
export function toOcrCandidates(parsed, today) {
  const drugs = parsed.blocks.flatMap(b => [...b.rps.values()].flatMap(rp => rp.drugs));
  return toCandidates(parsed, today).map((c, i) => {
    const d = drugs[i];
    const reasons = [OCR_REASON, ...(parsed.reviewNotes || []), ...(d.reviewNotes || []), ...c.reviewReasons];
    if (d.lowConfidence) reasons.push('読み取りが不確かな行があります（赤い行）。');
    const ocrText = d.ocrLines.map(l => l.text).join('\n').slice(0, MAX_OCR_TEXT);
    return {
      ...c, source: 'ocr', include: false, needsReview: true,
      reviewReasons: [...new Set(reasons)],
      ocrLines: d.ocrLines, lowConfidence: d.lowConfidence, ocrText,
    };
  });
}

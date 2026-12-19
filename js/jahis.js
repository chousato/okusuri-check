// JAHIS 電子版お薬手帳データ Ver.2.5/2.6。解析と候補作成のみを行う。
import { units, SCALE, validDate } from './plan.js';

export class JahisError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function decodeShiftJIS(bytes) {
  try {
    return new TextDecoder('shift_jis', { fatal: true }).decode(bytes);
  } catch {
    throw new JahisError('encoding', '文字を正しく読み取れません。もう一度撮影してください。');
  }
}

export function isJahisText(text) {
  return typeof text === 'string' && /^\uFEFF?JAHISTC\d{2},\d+(?:\r|\n|$)/.test(text);
}

export const MAX_QR_TEXT = 262144; // 1回の読取で保持する文字数の上限
function splitLines(text) {
  if (typeof text !== 'string' || text.length > MAX_QR_TEXT)
    throw new JahisError('size', '一度に読み取れる量を超えています。調剤ごとに撮影してください。');
  const lines = text.replace(/^\uFEFF/, '').replace(/\x1a\s*$/, '').split(/\r\n|\r|\n/).filter(l => l.trim());
  if (lines.length > 4096 || lines.some(l => l.length > 4096 || /[\u0000-\u001f\u007f\uFFFD\uFEFF]/.test(l)))
    throw new JahisError('invalid-text', '読み取った文字や行数を確認できません。');
  return lines;
}

function checkedLines(text) {
  const lines = splitLines(text);
  if (!isJahisText(lines[0]))
    throw new JahisError('not-jahis', 'お薬手帳のQRコードではありません。');
  // Ver.2.2（JAHISTC04）〜Ver.2.6（JAHISTC08）は、読み取るレコード（5・11・201・281・301・311・391・911）の
  // 並びが同じ。改版はレコードや末尾の項目の追加のみ（JAHIS仕様書 Ver.2.5 改定履歴）。
  if (!SUPPORTED.test(lines[0]))
    throw new JahisError('version', '対応するのは薬局から本人向けのお薬手帳QR（JAHISTC04〜08）です。手入力してください。');
  if (lines.slice(1).some(l => !/^\d{1,3},/.test(l)))
    throw new JahisError('record', '別のデータが混ざっているか、読み取れない行があります。');
  return lines;
}

const SUPPORTED = /^JAHISTC0[4-8],1$/;

function splitError() {
  throw new JahisError('split', '分割QRの番号や内容が一致しません。同じ組を撮り直してください。');
}

/** 911 の連番は 1 始まり。項目の欠落・重複も分割失敗として扱う。 */
export function splitInfo(text) {
  const rows = checkedLines(text).filter(l => /^911,/.test(l));
  if (!rows.length) return null;
  const [, id, count, n, ...extra] = rows[0].split(',');
  if (rows.length !== 1 || extra.length || !/^\d{14}$/.test(id) ||
      !/^\d{1,3}$/.test(count) || !/^\d{1,3}$/.test(n) ||
      Number(count) < 2 || Number(n) < 1 || Number(n) > Number(count)) splitError();
  return { id, total: Number(count), index: Number(n) };
}

export function joinSplitTexts(texts) {
  if (!Array.isArray(texts) || !texts.length) splitError();
  const parts = texts.map(t => ({ t, info: splitInfo(t) }));
  const first = parts[0].info;
  if (!first || parts.length !== first.total || parts.some(p => p.info?.id !== first.id || p.info.total !== first.total))
    splitError();
  parts.sort((a,b) => a.info.index - b.info.index);
  const headers = new Set(parts.map(({ t }) => splitLines(t)[0]));
  if (headers.size !== 1) splitError();
  const lines = [...headers];
  parts.forEach(({ t, info }, i) => {
    if (info.index !== i + 1) splitError();
    lines.push(...splitLines(t).slice(1).filter(l => !/^911,/.test(l)));
  });
  return lines.join('\r\n');
}

const ERAS = {
  M: ['1868-09-08', '1912-07-29'], T: ['1912-07-30', '1926-12-24'],
  S: ['1926-12-25', '1989-01-07'], H: ['1989-01-08', '2019-04-30'], R: ['2019-05-01', '9999-12-31'],
};

export function parseJahisDate(s) {
  const m = /^(\d{4}|[MTSHR]\d{2})(\d{2})(\d{2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const era = ERAS[m[1][0]];
  const year = era ? Number(era[0].slice(0,4)) - 1 + Number(m[1].slice(1)) : m[1];
  const date = [year, m[2], m[3]].join('-');
  if (!validDate(date) || (era && (date < era[0] || date > era[1]))) return null;
  return date;
}

/** 読取中の原文だけで照合する。患者情報は解析結果にも薬の候補にも入れない。 */
export function checkPatients(texts) {
  const known = [];
  for (const text of texts) {
    for (const line of splitLines(text)) {
      if (!line.startsWith('1,')) continue;
      const [, name, sex, birth] = line.split(',');
      const fields = [normalize(name), normalize(sex), parseJahisDate(birth)];
      if (birth?.trim() && !fields[2]) throw new JahisError('patient-date', '患者情報の日付を確認できません。');
      fields.forEach((value, i) => {
        if (!value) return;
        if (known[i] && known[i] !== value)
          throw new JahisError('patient', '別の方の情報が含まれています。ご本人の分だけを撮り直してください。');
        known[i] = value;
      });
    }
  }
}

function invalidRecord() {
  throw new JahisError('record', '調剤日、薬の名前、薬と用法の組み合わせを確認できません。撮り直すか手入力してください。');
}

function amountUnits(s) {
  try {
    const n = units(s);
    return n < 1000000 * SCALE ? n : null;
  } catch {
    return null;
  }
}

export function parseJahis(text) {
  const lines = checkedLines(text);
  if (lines.some(l => l.startsWith('911,'))) splitError();
  checkPatients([text]);
  const blocks = [];
  let cur, lastDrug, drugCount = 0;
  for (const line of lines.slice(1)) {
    const [rec, no, value, amount = '', unit = '', formCode = ''] = line.split(',').map(s => s.trim());
    if (rec === '5') {
      const date = parseJahisDate(no);
      if (!date) invalidRecord();
      cur = { date, pharmacy: null, rps: new Map() };
      blocks.push(cur);
      lastDrug = null;
      continue;
    }
    if (rec === '11' && cur) cur.pharmacy = no || null;
    if (!['201','281','301','311','391'].includes(rec)) continue;
    if (!cur || !/^\d{1,4}$/.test(no) || !Number(no) || value == null) invalidRecord();
    if (!cur.rps.has(no)) cur.rps.set(no, { no, drugs: [], usage: null, usageNotes: [] });
    const rp = cur.rps.get(no);
    if (rec === '201') {
      if (!value || ++drugCount > 512 || rp.usage) invalidRecord();
      const n = amountUnits(amount);
      const drug = { name: value, amountText: amount, amount: n === null ? null : n / SCALE, unit, supplements: [] };
      rp.drugs.push(drug);
      lastDrug = { rp, drug };
    } else if (rec === '281') {
      if (!value || lastDrug?.rp !== rp) invalidRecord();
      lastDrug.drug.supplements.push(value);
    } else if (rec === '301') {
      if (!rp.drugs.length || rp.usage) invalidRecord();
      rp.usage = { text: value, quantity: amount, quantityUnit: unit, formCode };
      lastDrug = null;
    } else {
      if (!value || !rp.usage) invalidRecord();
      rp.usageNotes.push(value);
    }
  }
  if (!drugCount || blocks.some(b => !b.rps.size || [...b.rps.values()].some(rp => !rp.usage))) invalidRecord();
  return { version: lines[0].slice(0, 9), blocks };
}

export function readable(s) {
  return String(s || '').normalize('NFKC');
}
function normalize(s) {
  return readable(s).replace(/\s/g, '');
}

// 未知の文言が残る場合は時間帯を断定しない。回数だけから朝・昼・晩を推測しない。
export function parseUsage(text) {
  const t = normalize(text);
  if (t.length>256) return {slots:[],timesPerDay:null,certain:false};
  const counts = [...t.matchAll(/(?:分(\d+)|1日(\d+)回)/g)].map(m => Number(m[1] ?? m[2]));
  const stated = counts[0] ?? null;
  const times = t.replace(/分\d+|1日\d+回/g, '').replace(/[【】()[\]「」・、,]/g, '');
  const seen = new Set();
  let repeated = false;
  function add(slot) {
    if (seen.has(slot)) repeated = true;
    seen.add(slot);
  }
  // 食事との関係は時間帯の語の直後の「食前」「食後」などで読む。
  // 「朝夕食後」のように後ろの時間帯にだけ付いた語は、その前の語のない時間帯にも当てはめる。
  const timings = {};
  let waiting = [];
  const rest = times.replace(/(毎食|朝|昼|夕|晩|寝る前|ねる前|就寝前|眠前)(食?(?:直前|直後|前|後|間))?/g, (_, word, meal = '') => {
    let slots;
    if (word === '毎食') slots = ['morning', 'noon', 'evening'];
    else if (word === '朝') slots = ['morning'];
    else if (word === '昼') slots = ['noon'];
    else if (word === '夕' || word === '晩') slots = ['evening'];
    else slots = ['bedtime'];
    slots.forEach(add);
    if (slots[0] === 'bedtime') waiting = [];
    else if (!meal) waiting.push(...slots);
    else {
      const timing = MEAL_WORD[meal.replace(/^食/, '')];
      for (const s of [...waiting, ...slots]) timings[s] = timing;
      waiting = [];
    }
    return '#' + meal;
  });
  const slots = ['morning', 'noon', 'evening', 'bedtime'].filter(s => seen.has(s));
  const simple = /^(?:毎日|毎)?#(?:食?(?:直前|直後|前|後|間))?(?:(?:と|及び)?#(?:食?(?:直前|直後|前|後|間))?)*(?:に)?(?:服用|内服)?$/.test(rest);
  const certain = slots.length > 0 && !repeated && simple && counts.every(n => n === slots.length);
  return { slots: simple ? slots : [], timesPerDay: simple && slots.length ? slots.length : stated, certain,
    timings: simple ? timings : {} };
}
const MEAL_WORD = { 直前: 'justBefore', 直後: 'justAfter', 前: 'before', 後: 'after', 間: 'between' };

const NON_DAILY = /中\d+日|隔|奇数|偶数|曜日?|週|[月火水木金土日][・、,][月火水木金土日]|休薬|休止|中止|増量|減量|漸|増減|調節|交互|おき|おく|ごと|毎月|日目|日間|日置|日毎|日おき|日から|日まで|日より|日以降|指定日|特定日|\d+月|\d+[/.-]\d+[/.-]\d+|初日|翌日|明日|本日|除く|以外|のみ休|飲まない|不要|なし|抜き|しない|禁止/;
const AS_NEEDED = /頓服|屯服|必要時|適宜|発熱時|疼痛時|痛む時|症状時|不眠時|眠れない/;
const HOLD = 'この指示を毎日の予定に変換できません。薬局の指示を確認してください。';
const INTERVAL_REVIEW = '数日おきに飲む薬です。開始日と飲む日の数を確認してください。';

// 「隔日」「3日ごと」「中2日」などの間隔の言い方を1つだけ取り出す。残りの文は今までどおり確かめる。
// 「N日おき」（N≧2）は「N日ごと」か「N+1日ごと」かが人によって違うため、日数を決めずに確認を求める。
const INTERVAL = /隔日(?:に)?|[1一]日(?:おき|置き)(?:に)?|([2-9]|[12]\d|30)日(?:毎|ごと)(?:に)?|中([1-9]|1\d|2[0-9])日(?:あけて|空けて|おいて|おき|置き)?(?:に)?|(\d+)日(?:おき|置き)(?:に)?/;
export function findInterval(s) {
  const m = INTERVAL.exec(s);
  // 「102日ごと」の途中の「2日ごと」のように、数字の途中から読んだものは使わない。
  if (!m || /\d/.test(s[m.index - 1] ?? '')) return null;
  const rest = s.slice(0, m.index) + s.slice(m.index + m[0].length);
  if (m[1]) return { intervalDays: Number(m[1]), rest };
  if (m[2]) return { intervalDays: Number(m[2]) + 1, rest };
  if (m[3]) {
    const n = Number(m[3]);
    if (n < 2 || n > 29) return null;
    return { intervalDays: null, rest,
      reason: '「' + n + '日おき」は「' + n + '日ごと」か「' + (n + 1) + '日ごと」かを確認して選んでください。' };
  }
  return { intervalDays: 2, rest };
}

export function toCandidates(parsed, today) {
  const out = [];
  for (const [blockIndex, block] of parsed.blocks.entries()) {
    for (const rp of block.rps.values()) {
      const { text, formCode, quantity, quantityUnit } = rp.usage;
      const count = /^\d+$/.test(quantity) && Number(quantity) >= 1 && Number(quantity) <= 3660 ? Number(quantity) : null;
      const byTimes = /^(回分|回)$/.test(quantityUnit);
      const byDays = /^(日分|日)$/.test(quantityUnit);
      const special = ['6','7'].includes(formCode);
      const prn = formCode === '3' || (special && byTimes);
      const daily = formCode === '1' || (special && byDays);
      const days = daily && byDays ? count : null;
      for (const d of rp.drugs) {
        const notes = [...d.supplements, ...rp.usageNotes];
        const note = [text, ...notes].filter(Boolean).map(readable).join(' ／ ');
        const raw = normalize(note);
        const interval = findInterval(raw);
        const reasons = [];
        let intervalDays = null;
        let unsupported = false, dose = null, total = null, slots = [], timings = null;
        const amount = amountUnits(d.amountText);
        if (!d.unit) reasons.push('量の単位を確認してください。');
        if (!amount) reasons.push('量が不明か、扱える範囲を超えています。');
        if (!text) reasons.push('用法が記載されていません。');
        if (prn) {
          reasons.push('頓服薬です。1日の上限と、あける時間を確かめて入れてください。');
          if (!byTimes || !count) reasons.push('処方された回数を確認してください。');
          if (amount && d.unit) {
            dose = amount / SCALE;
            if (byTimes && count) total = amount * count / SCALE;
          }
          if (notes.some(s => normalize(s) !== '一包化')) {
            dose = null;
            total = null;
            reasons.push('補足を確認し、1回の量を確かめてください。');
          }
        } else if (!daily || byTimes || AS_NEEDED.test(raw) || NON_DAILY.test(interval ? interval.rest : raw)) {
          unsupported = true;
          reasons.push(HOLD);
        } else {
          // 間隔の言い方を除いた用法で時間帯を読む（例「1日1回朝食後 隔日」→「1日1回朝食後」）。
          const u = parseUsage(interval ? findInterval(normalize(text))?.rest ?? text : text);
          if (interval) {
            intervalDays = interval.intervalDays;
            reasons.push(INTERVAL_REVIEW);
            if (interval.reason) reasons.push(interval.reason);
          }
          if (u.certain) {
            slots = u.slots;
            if (Object.keys(u.timings).length) timings = u.timings;
          }
          else reasons.push('用法から毎回の時間帯と回数を確定できません。');
          if (!days) reasons.push('処方日数と調剤単位を確認してください。');
          if (amount && d.unit && days) total = amount * days / SCALE;
          // 補足が間隔の言い方だけなら、補足の確認は求めない（間隔の確認は上で求めている）。
          const plain = s => { const n = normalize(s); return n === '一包化' || (!!interval && findInterval(n)?.rest === ''); };
          if (notes.some(s => !plain(s))) {
            reasons.push('補足があります。各回の量、時間帯、服用日を確認してください。');
          } else if (u.certain && amount && d.unit) {
            if (amount % slots.length === 0) dose = amount / slots.length / SCALE;
            else reasons.push('1日の量を回数で正確に割り切れません。各回の量を確認してください。');
          }
        }
        out.push({
          name: readable(d.name), unit: readable(d.unit), startDate: today,
          dispensedDate: block.date, blockIndex, rpNo: rp.no, pharmacy: block.pharmacy,
          note, source: 'qr', qrAmount: d.amountText, qrUsage: text, qrFormCode: formCode,
          qrSupplements: [...d.supplements], qrUsageNotes: [...rp.usageNotes],
          days, total, quantity, quantityUnit, kind: prn ? 'prn' : 'regular', slots, dose,
          ...(timings ? { timings } : {}), ...(intervalDays ? { intervalDays } : {}),
          ...(prn ? { maxPerDay: null, minIntervalHours: null } : {}),
          include: !reasons.length && parsed.blocks.length === 1,
          needsReview: reasons.length > 0, reviewReasons: reasons, unsupported,
        });
      }
    }
  }
  return out;
}

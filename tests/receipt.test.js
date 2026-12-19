// receipt.js（明細の写真から読んだ文字の解析）の試験。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReceipt, toOcrCandidates, normalizeLine } from '../js/receipt.js';

const TODAY = '2026-12-19';
const lines = (...texts) => texts.map(t => (typeof t === 'string' ? { text: t, confidence: 90 } : t));
const drugsOf = (p) => p.blocks.flatMap(b => [...b.rps.values()].flatMap(rp => rp.drugs.map(d => ({ ...d, rp }))));

// 薬剤情報提供書に近い並び（説明文や患者情報を含む）
const INFO_SHEET = lines(
  '薬 剤 情 報 提 供 書',
  'シケン タロウ 様',
  '生年月日 昭和25年1月1日 男',
  '調剤日 2026年12月18日',
  '試験薬局 TEL 03-0000-0000',
  '薬品名 用法・用量 効能・効果',
  'アムロジピン錠5mg「サワイ」 1錠',
  '1日1回 朝食後 7日分',
  '血圧を下げるお薬です。',
  'マグミット錠330mg 3錠',
  '1日3回 毎食後 7日分',
  '便をやわらかくするお薬です。',
  'ロキソプロフェンNa錠60mg 1錠',
  '疼痛時 1回1錠 10回分',
  '痛みや熱をおさえます。',
);

// お薬手帳シールに近い並び（1行目に日付、全角数字や空白の混ざり）
const STICKER = lines(
  '令和8年12月18日 試験薬局',
  'シケン ハナコ 様',
  '【般】ファモチジン錠２０ｍｇ ２錠',
  'ムコスタ錠100mg 3錠',
  '1 日 2 回 朝 夕 食 後 1 4 日 分',
);

test('文字を整える', () => {
  assert.equal(normalizeLine('１ 日 ３ 回 毎 食 後'), '1日3回毎食後');
  assert.equal(normalizeLine('アムロジピン錠 5 mg　1錠'), 'アムロジピン錠5mg 1錠');
});

test('薬剤情報提供書：薬・量・用法・日数・調剤日を読む', () => {
  const p = parseReceipt(INFO_SHEET, TODAY);
  assert.equal(p.version, 'OCR');
  assert.equal(p.blocks.length, 1);
  assert.equal(p.blocks[0].date, '2026-12-18');
  assert.equal(p.dateSource, 'label');
  assert.equal(p.blocks[0].pharmacy, '試験薬局');
  const d = drugsOf(p);
  assert.deepEqual(d.map(x => x.name), ['アムロジピン錠5mg「サワイ」', 'マグミット錠330mg', 'ロキソプロフェンNa錠60mg']);
  assert.deepEqual(d.map(x => [x.amountText, x.unit]), [['1', '錠'], ['3', '錠'], ['1', '錠']]);
  assert.deepEqual(d[0].rp.usage, { text: '1日1回朝食後', quantity: '7', quantityUnit: '日分', formCode: '1' });
  assert.equal(d[1].rp.usage.text, '1日3回毎食後');
  assert.deepEqual(d[2].rp.usage, { text: '疼痛時', quantity: '10', quantityUnit: '回分', formCode: '3' });
  assert.deepEqual(d[0].ocrLines.map(l => l.text), ['アムロジピン錠5mg「サワイ」1錠', '1日1回朝食後7日分']);
});

test('お薬手帳シール：同じ用法の薬をまとめる（Rp）', () => {
  const p = parseReceipt(STICKER, TODAY);
  assert.equal(p.blocks[0].date, '2026-12-18');
  const d = drugsOf(p);
  assert.equal(d.length, 2);
  assert.equal(d[0].name, '【般】ファモチジン錠20mg');
  assert.equal(d[0].rp, d[1].rp);
  assert.deepEqual(d[0].rp.usage, { text: '1日2回朝夕食後', quantity: '14', quantityUnit: '日分', formCode: '1' });
  const c = toOcrCandidates(p, TODAY);
  assert.deepEqual(c.map(x => [x.slots, x.dose, x.days]), [[['morning', 'evening'], 1, 14], [['morning', 'evening'], 1.5, 14]]);
});

test('候補は必ず要確認・未選択で、写真由来と分かる', () => {
  const c = toOcrCandidates(parseReceipt(INFO_SHEET, TODAY), TODAY);
  assert.equal(c.length, 3);
  for (const x of c) {
    assert.equal(x.source, 'ocr');
    assert.equal(x.include, false);
    assert.equal(x.needsReview, true);
    assert.equal(x.reviewReasons[0], '写真から読み取った内容です。明細と見比べてください。');
    assert.ok(x.ocrText.length > 0 && x.ocrText.length <= 3000);
  }
  assert.deepEqual(c[0].slots, ['morning']);
  assert.equal(c[0].dose, 1);
  assert.equal(c[0].total, 7);
  assert.equal(c[0].dispensedDate, '2026-12-18');
  assert.equal(c[2].kind, 'prn');
  assert.equal(c[2].dose, 1);
  assert.equal(c[2].total, 10);
});

test('患者の名前・生年月日は結果に一切残らない', () => {
  const p = parseReceipt(lines(...INFO_SHEET.map(l => l.text), '患者氏名 シケンタロウ', 'シケン タロウ 殿'), TODAY);
  const c = toOcrCandidates(p, TODAY);
  const all = JSON.stringify(c) + JSON.stringify(p, (k, v) => (v instanceof Map ? [...v.values()] : v));
  for (const word of ['シケン', 'タロウ', '昭和25', '1950', '様', '生年月日']) assert.ok(!all.includes(word), word);
});

test('1回量と1日の回数から1日量を出し、確認を求める', () => {
  const p = parseReceipt(lines('調剤日 R8.12.18', 'ムコダイン錠500mg', '1回1錠 1日3回 毎食後 5日分'), TODAY);
  const [d] = drugsOf(p);
  assert.equal(d.amountText, '3');
  assert.match(d.reviewNotes.join(), /1日量にしました/);
  const [c] = toOcrCandidates(p, TODAY);
  assert.equal(c.dose, 1);
  assert.equal(c.total, 15);
});

test('1日量の記載をそのまま使う', () => {
  const p = parseReceipt(lines('交付日 2026/12/18', 'カルボシステイン錠250mg', '1日6錠 1日3回 毎食後 7日分'), TODAY);
  const [c] = toOcrCandidates(p, TODAY);
  assert.equal(c.dose, 2);
  assert.equal(c.dispensedDate, '2026-12-18');
});

test('1行に名前・量・用法がそろっている場合', () => {
  const [c] = toOcrCandidates(parseReceipt(lines('調剤日 2026年12月18日', 'ビオフェルミン錠剤 3錠 1日3回毎食後 7日分'), TODAY), TODAY);
  assert.equal(c.name, 'ビオフェルミン錠剤');
  assert.deepEqual([c.slots.length, c.dose, c.days], [3, 1, 7]);
  const [d] = toOcrCandidates(parseReceipt(lines('調剤日 2026年12月18日', 'ツムラ葛根湯エキス顆粒 3包 1日3回毎食前 7日分'), TODAY), TODAY);
  assert.equal(d.name, 'ツムラ葛根湯エキス顆粒');
  assert.equal(d.qrUsage, '1日3回毎食前');
  assert.equal(d.days, 7);
});

test('食前・何日おきの指示は文のまま残す（判断は用法の解析に任せる）', () => {
  const p = parseReceipt(lines('調剤日 2026年12月18日', 'ボグリボースOD錠0.2mg 3錠', '1日3回 毎食直前 14日分',
    'フォサマック錠35mg 1錠', '7日おき 1日1回 起床時 4日分'), TODAY);
  const d = drugsOf(p);
  assert.equal(d[0].rp.usage.text, '1日3回毎食直前');
  assert.equal(d[1].rp.usage.text, '7日おき1日1回起床時');
});

test('調剤日がないときは今日にして確認を求める', () => {
  const p = parseReceipt(lines('アムロジピン錠5mg 1錠', '1日1回朝食後 7日分'), TODAY);
  assert.equal(p.blocks[0].date, TODAY);
  assert.equal(p.dateSource, 'today');
  assert.match(toOcrCandidates(p, TODAY)[0].reviewReasons.join(), /調剤日が読み取れませんでした/);
});

test('読み取りが不確かな行に印を付ける', () => {
  const p = parseReceipt(lines('調剤日 2026年12月18日', { text: 'アムロジピン錠5mg 1錠', confidence: 55 }, '1日1回朝食後 7日分'), TODAY);
  const [c] = toOcrCandidates(p, TODAY);
  assert.equal(c.lowConfidence, true);
  assert.equal(c.ocrLines[0].confidence, 55);
  assert.ok(c.reviewReasons.some(r => r.includes('赤い行')));
});

test('薬が見つからなければ候補はない', () => {
  const p = parseReceipt(lines('領収証', '合計 1,230円', 'シケン タロウ 様'), TODAY);
  assert.equal(p.blocks.length, 0);
  assert.deepEqual(toOcrCandidates(p, TODAY), []);
  assert.deepEqual(parseReceipt(null, TODAY).blocks, []);
});

test('説明文の「錠」は薬の名前にしない', () => {
  const p = parseReceipt(lines('調剤日 2026年12月18日', 'この錠剤は噛まずに飲んでください。', 'アムロジピン錠5mg 1錠', '1日1回朝食後 7日分'), TODAY);
  assert.deepEqual(drugsOf(p).map(d => d.name), ['アムロジピン錠5mg']);
});

test('読み違えた頓服の用法（疼痛時→天痛時）を薬の名前にしない', () => {
  const p = parseReceipt(lines('調剤日 2026年12月18日', 'ロキソプロフェンNa錠60mg 1錠', '天痛時1回1錠10回分'), TODAY);
  const d = drugsOf(p);
  assert.deepEqual(d.map(x => x.name), ['ロキソプロフェンNa錠60mg']);
  assert.deepEqual(d[0].rp.usage, { text: '天痛時', quantity: '10', quantityUnit: '回分', formCode: '3' });
});

test('表の行がつながって読まれても、用法に説明文を含めない', () => {
  const p = parseReceipt(lines('交付日令和8年12月18日試験薬局', 'ファモチジン錠20mg「サワイ」2錠1日2回朝夕食後14日分胃酸をおさえます'), TODAY);
  assert.equal(p.blocks[0].pharmacy, '試験薬局');
  assert.equal(p.blocks[0].date, '2026-12-18');
  const [d] = drugsOf(p);
  assert.deepEqual([d.name, d.amountText, d.rp.usage.text, d.rp.usage.quantity], ['ファモチジン錠20mg「サワイ」', '2', '1日2回朝夕食後', '14']);
});

test('通し番号や罫線の付いた薬名も読む（試験用明細の読み取り結果）', () => {
  const lines = [
    [92, 'お薬の説明書'], [90, 'シケン タロウ 様'], [91, '調剤日 2026年12月19日'], [95, '試験見本薬局 (架空)'],
    [91, '1  アムロジピン錠5mg 1回1錠'], [94, '1日1回朝食後 14日分'], [95, '(はたらき) 血圧を下げます'],
    [84, '2 __ 酸化マグネシウム錠330mg 1回1錠'], [94, '1日3回毎食後 14日分'],
    [86, '3 ボグリボース0OD錠0.2mg 1回1錠'], [90, '1日3回毎食直前 14日分'],
    [88, '4 フロセミド錠20mg 1回1錠'], [93, '1日1回朝食後 隔日 7日分'],
    [88, '5 _ ロキソプロフェンNa錠60mg 1回1錠'], [32, '癒痛時 10回分'],
  ].map(([confidence, text]) => ({ confidence, text }));
  const parsed = parseReceipt(lines, '2026-12-19');
  const drugs = [...parsed.blocks[0].rps.values()].flatMap((rp) => rp.drugs.map((d) => [d.name, rp.usage.text, rp.usage.quantity]));
  assert.deepEqual(drugs.map((d) => d[0]), ['アムロジピン錠5mg', '酸化マグネシウム錠330mg', 'ボグリボース0OD錠0.2mg', 'フロセミド錠20mg', 'ロキソプロフェンNa錠60mg']);
  assert.equal(drugs[3][1].includes('隔日'), true);
  assert.equal(JSON.stringify(parsed).includes('シケン'), false);
});

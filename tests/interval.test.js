// 飲む間隔（数日おきの薬）の試験。TZ=Asia/Tokyo で実行する。
import test from 'node:test';
import assert from 'node:assert/strict';
import { makePlan, within, nextDosingDate, dosingDates } from '../js/plan.js';
import { scheduledItems, missedToday, dayMark, restingMeds, DEFAULT_DEADLINES } from '../js/rules.js';
import { resumeMedicine } from '../js/records.js';
import { parseJahis, toCandidates } from '../js/jahis.js';
import { prepareBackup } from '../js/backup.js';
import { merge } from '../js/sync.js';
import { period, datesText } from '../js/ui.js';
import { regular, jahisText } from './helpers.js';

const at = (s) => new Date(s + '+09:00');
const every2 = (over = {}) => regular({ intervalDays: 2, ...over });
const dates = (from, n) => Array.from({ length: n }, (_, i) => {
  const d = new Date(from + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + i); return d.toISOString().slice(0, 10);
});
const dosed = (meds, from, n) => dates(from, n).filter((d) => scheduledItems(meds, d).length);

test('2日ごと・朝だけ・7日分：1/4から1日おきに7回、最後は1/16', () => {
  const p = makePlan(every2());
  assert.deepEqual(p.first, { date: '2027-01-04', slot: 'morning' });
  assert.deepEqual(p.last, { date: '2027-01-16', slot: 'morning' });
  assert.equal(p.count, 7);
  assert.equal(p.total, 7);
  assert.deepEqual(dosed([every2()], '2027-01-01', 20),
    ['2027-01-04', '2027-01-06', '2027-01-08', '2027-01-10', '2027-01-12', '2027-01-14', '2027-01-16']);
  assert.equal(within(p, '2027-01-05', 'morning'), false);
});

test('3日ごと・朝晩・総量指定・晩から開始：開始日の晩、その後3日ごと', () => {
  const m = regular({ intervalDays: 3, slots: ['morning', 'evening'], days: null, total: 5, startSlot: 'evening' });
  const p = makePlan(m);
  assert.deepEqual(p.first, { date: '2027-01-04', slot: 'evening' });
  assert.deepEqual(p.last, { date: '2027-01-10', slot: 'evening' });
  assert.equal(p.count, 5);
  const items = dates('2027-01-03', 10).flatMap((d) => scheduledItems([m], d).map((i) => d + ' ' + i.slot));
  assert.deepEqual(items, ['2027-01-04 evening', '2027-01-07 morning', '2027-01-07 evening', '2027-01-10 morning', '2027-01-10 evening']);
});

test('数日おきの薬は、飲む時間帯の中から開始する', () => {
  assert.throws(() => makePlan(every2({ startSlot: 'evening' })), /開始する時間帯/);
  assert.throws(() => makePlan(every2({ intervalDays: 31 })));
  assert.throws(() => makePlan(every2({ intervalDays: 1.5 })));
});

test('毎日（間隔1）は今までと同じ', () => {
  const a = makePlan(regular({ startSlot: 'evening' }));
  const b = makePlan(regular({ startSlot: 'evening', intervalDays: 1 }));
  assert.deepEqual(a, b);
  assert.deepEqual(a.first, { date: '2027-01-05', slot: 'morning' });
});

test('飲まない日は飲み忘れにならず、カレンダーも予定なし', () => {
  const meds = [every2()];
  assert.deepEqual(missedToday(meds, [], at('2027-01-05T20:00:00'), DEFAULT_DEADLINES), {});
  assert.equal(missedToday(meds, [], at('2027-01-06T10:01:00'), DEFAULT_DEADLINES).morning.length, 1);
  const now = at('2027-01-20T12:00:00');
  assert.equal(dayMark(meds, [], '2027-01-05', now), 'none');
  assert.equal(dayMark(meds, [], '2027-01-06', now), 'missed');
});

test('今日は飲まない日の薬と、次に飲む日', () => {
  const meds = [every2(), regular({ id: 2 })];
  assert.deepEqual(restingMeds(meds, '2027-01-05').map((r) => [r.med.id, r.next]), [[1, '2027-01-06']]);
  assert.deepEqual(restingMeds(meds, '2027-01-04'), []);
  assert.deepEqual(restingMeds(meds, '2027-01-03'), []); // 開始前
  assert.deepEqual(restingMeds(meds, '2027-01-17'), []); // 処方期間の後
  assert.deepEqual(restingMeds([every2({ stopDate: '2027-01-05', stopSlot: 'morning' })], '2027-01-05'), []);
  // 次に飲む日から中止する予定なら、次の予定はない
  assert.deepEqual(restingMeds([every2({ stopDate: '2027-01-06', stopSlot: 'morning' })], '2027-01-05')[0].next, null);
});

test('中止して再開しても、飲む日は最初の開始日から数える', () => {
  const data = { medicines: [every2({ stopDate: '2027-01-06', stopSlot: 'morning' })], intakes: [], settings: {} };
  resumeMedicine(data, 1, '2027-01-09');
  const meds = data.medicines;
  assert.deepEqual(dosed(meds, '2027-01-04', 13), ['2027-01-04', '2027-01-10', '2027-01-12', '2027-01-14', '2027-01-16']);
  assert.equal(nextDosingDate(makePlan(meds[0]), '2027-01-09'), '2027-01-10');
});

test('飲む日の並びと期間の表示', () => {
  const p = makePlan(every2());
  assert.deepEqual(dosingDates(p, 3), ['2027-01-04', '2027-01-06', '2027-01-08']);
  assert.equal(datesText(dosingDates(p, 3)), '1月4日（月）・6日（水）・8日（金）');
  assert.equal(datesText(['2027-01-30', '2027-02-01']), '1月30日（土）・2月1日（月）');
  assert.match(period(every2()), /（2日ごと・7回・計7錠）/);
  assert.doesNotMatch(period(regular()), /日ごと/);
});

test('お薬手帳QRの間隔の言い方', () => {
  const cand = (usage, notes = []) => toCandidates(parseJahis(jahisText(
    ['201,1,試験錠,1,錠,1', '301,1,' + usage + ',7,日分,1', ...notes.map((n) => '311,1,' + n)])), '2027-01-04')[0];
  assert.equal(cand('1日1回朝食後 1日おき').intervalDays, 2);
  assert.equal(cand('1日1回朝食後 1日おきに').intervalDays, 2);
  assert.equal(cand('1日1回朝食後 3日ごと').intervalDays, 3);
  assert.equal(cand('1日1回朝食後 7日毎').intervalDays, 7);
  assert.equal(cand('1日1回朝食後 中2日').intervalDays, 3);
  assert.equal(cand('１日１回朝食後　隔日').intervalDays, 2); // 全角
  const noted = cand('1日1回朝食後', ['隔日']);
  assert.equal(noted.intervalDays, 2);
  assert.equal(noted.dose, 1); // 補足が間隔だけなら1回量を出す
  assert.deepEqual(noted.slots, ['morning']);
  const unsure = cand('1日1回朝食後 2日おき');
  assert.equal(unsure.intervalDays, undefined);
  assert.equal(unsure.unsupported, false);
  assert.ok(unsure.reviewReasons.includes('「2日おき」は「2日ごと」か「3日ごと」かを確認して選んでください。'));
  assert.equal(unsure.include, false);
  for (const usage of ['1日1回朝食後 1日ごと', '1日1回朝食後 31日ごと', '1日1回朝食後 隔日 毎週月曜', '1日1回朝食後 中30日']) {
    assert.equal(cand(usage).unsupported, true, usage);
  }
  assert.equal(cand('1日1回朝食後').intervalDays, undefined);
});

const backup = (medicines) => ({
  app: 'okusuri-check', format: 3, revision: 1, exportedAt: '2027-01-04T00:00:00.000Z',
  medicines, intakes: [], settings: {},
});

test('控え：飲む間隔の検査', async () => {
  const ok = await prepareBackup(backup([every2()]));
  assert.equal(ok.medicines[0].intervalDays, 2);
  await prepareBackup(backup([regular({ intervalDays: 1 })]));
  for (const k of [0, 31, 1.5, '2']) await assert.rejects(prepareBackup(backup([regular({ intervalDays: k })])), /飲む間隔/);
  const prn = { id: 1, version: 1, name: '頓服', kind: 'prn', slots: [], dose: 1, unit: '錠', startDate: '2027-01-04', intervalDays: 2 };
  await assert.rejects(prepareBackup(backup([prn])), /飲む間隔/);
  const legacy = { id: 1, version: 1, name: '旧薬', kind: 'regular', slots: ['morning'], dose: 1, unit: '錠',
    startDate: '2027-01-04', legacy: true };
  await prepareBackup(backup([{ ...legacy, intervalDays: 1 }]));
  await assert.rejects(prepareBackup(backup([{ ...legacy, intervalDays: 2 }])), /飲む間隔/);
  // 履歴の版も同じ検査を通る
  const revised = every2({ version: 2, effectiveFrom: '2027-01-05', history: [regular({ intervalDays: 0 })] });
  await assert.rejects(prepareBackup(backup([revised])), /履歴 1 飲む間隔/);
});

test('同期：片側で飲む間隔を変えたら、その変更を取り込む', async () => {
  const base = { medicines: [regular()], intakes: [], settings: {} };
  const changed = { ...regular(), intervalDays: 2, version: 2, effectiveFrom: '2027-01-04', history: [regular()] };
  const local = { medicines: [changed], intakes: [], settings: {} };
  const remote = { medicines: [regular()], intakes: [], settings: {} };
  let asked = 0;
  const out = await merge(base, local, remote, async () => { asked++; return 'remote'; });
  assert.equal(asked, 0);
  assert.equal(out.medicines[0].intervalDays, 2);
  // 両側で違う変更なら利用者に選んでもらう
  const other = { medicines: [{ ...regular(), intervalDays: 3, version: 2, effectiveFrom: '2027-01-04', history: [regular()] }], intakes: [], settings: {} };
  const both = await merge(base, local, other, async () => { asked++; return 'remote'; });
  assert.equal(asked, 1);
  assert.equal(both.medicines[0].intervalDays, 3);
});

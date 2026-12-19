// 食事との関係（食前・食後など）の試験。
import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduledItems, dayItems, missedToday, DEFAULT_DEADLINES } from '../js/rules.js';
import { parseJahis, parseUsage, toCandidates } from '../js/jahis.js';
import { prepareBackup } from '../js/backup.js';
import { regular, jahisText } from './helpers.js';

const at = (s) => new Date(s + '+09:00');
const backup = (medicines) => ({
  app: 'okusuri-check', format: 2, revision: 1, exportedAt: '2027-01-04T00:00:00.000Z',
  medicines, intakes: [], settings: {},
});

test('同じ時間帯の中は 食直前・食前・指定なし・食直後・食後・食間 の順', () => {
  const kinds = ['between', 'after', 'justAfter', null, 'before', 'justBefore'];
  const meds = kinds.map((t, n) => regular({ id: n + 1, ...(t ? { timings: { morning: t } } : {}) }));
  const order = scheduledItems(meds, '2027-01-05').map((i) => i.med.timings?.morning ?? null);
  assert.deepEqual(order, ['justBefore', 'before', null, 'justAfter', 'after', 'between']);
  assert.deepEqual(dayItems(meds, [], '2027-01-05').map((i) => i.med.id), [6, 5, 4, 3, 2, 1]);
});

test('指定のない薬どうしは登録順のまま（時間帯の順が先）', () => {
  const meds = [regular({ id: 1, slots: ['evening'] }), regular({ id: 2 }), regular({ id: 3 }),
    regular({ id: 4, timings: { morning: 'after' } })];
  assert.deepEqual(scheduledItems(meds, '2027-01-05').map((i) => i.med.id), [2, 3, 4, 1]);
});

test('食前を付けても飲み忘れの締め時刻は変わらない', () => {
  const meds = [regular({ timings: { morning: 'before' } })];
  assert.deepEqual(missedToday(meds, [], at('2027-01-05T10:00:00'), DEFAULT_DEADLINES), {});
  assert.equal(missedToday(meds, [], at('2027-01-05T10:01:00'), DEFAULT_DEADLINES).morning.length, 1);
});

test('用法から食事との関係を読む', () => {
  assert.deepEqual(parseUsage('1日3回毎食前').timings, { morning: 'before', noon: 'before', evening: 'before' });
  assert.deepEqual(parseUsage('1日2回朝食前・夕食後').timings, { morning: 'before', evening: 'after' });
  assert.deepEqual(parseUsage('1日1回朝食直前').timings, { morning: 'justBefore' });
  assert.deepEqual(parseUsage('1日2回朝夕食後').timings, { morning: 'after', evening: 'after' });
  assert.deepEqual(parseUsage('1日3回毎食間').timings, { morning: 'between', noon: 'between', evening: 'between' });
  assert.deepEqual(parseUsage('1日1回寝る前').timings, {});
  assert.deepEqual(parseUsage('1日2回夕食後寝る前').timings, { evening: 'after' });
  assert.equal(parseUsage('1日2回朝食前・夕食後').certain, true);
});

test('QRの候補に食事との関係が入る（確定できるときだけ）', () => {
  const text = jahisText(['201,1,試験錠,2,錠,1', '301,1,1日2回朝食前夕食後,7,日分,1']);
  const [c] = toCandidates(parseJahis(text), '2027-01-04');
  assert.deepEqual(c.timings, { morning: 'before', evening: 'after' });
  assert.equal(c.needsReview, false);
  const unsure = jahisText(['201,1,試験錠,3,錠,1', '301,1,1日3回朝食前,7,日分,1']);
  assert.equal('timings' in toCandidates(parseJahis(unsure), '2027-01-04')[0], false);
  const bed = jahisText(['201,1,試験錠,1,錠,1', '301,1,1日1回寝る前,7,日分,1']);
  assert.equal('timings' in toCandidates(parseJahis(bed), '2027-01-04')[0], false);
});

test('控え：正しい食事との関係は読める', async () => {
  const data = await prepareBackup(backup([regular({ slots: ['morning', 'bedtime'], days: 7, total: null,
    timings: { morning: 'justAfter' } })]));
  assert.deepEqual(data.medicines[0].timings, { morning: 'justAfter' });
});

test('控え：不正な食事との関係は拒否', async () => {
  const bad = [
    { timings: { bedtime: 'before' }, slots: ['morning', 'bedtime'], days: 7, total: null },
    { timings: { noon: 'before' } }, // 飲まない時間帯
    { timings: { morning: 'soon' } },
    { timings: {} },
    { timings: ['before'] },
  ];
  for (const over of bad) await assert.rejects(prepareBackup(backup([regular(over)])), /食事との関係/);
  const prn = { id: 1, version: 1, name: '頓服', kind: 'prn', slots: [], dose: 1, unit: '錠', startDate: '2027-01-04',
    timings: { morning: 'before' } };
  await assert.rejects(prepareBackup(backup([prn])), /食事との関係/);
});

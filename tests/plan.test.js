// plan.js（量の換算・処方期間・残量）の今の動作を記録する試験。
import test from 'node:test';
import assert from 'node:assert/strict';
import { units, SCALE, makePlan, within, inventory, plus, validDate } from '../js/plan.js';
import { regular } from './helpers.js';

test('量は10万分の1単位の整数で扱う', () => {
  assert.equal(units('1'), SCALE);
  assert.equal(units('0.5'), SCALE / 2);
  assert.equal(units('0.00001'), 1);
  assert.throws(() => units('0.000001'));
  assert.throws(() => units('-1'));
});

test('日付の加算と妥当性', () => {
  assert.equal(plus('2027-01-31', 1), '2027-02-01');
  assert.equal(validDate('2027-02-29'), false);
  assert.equal(validDate('2028-02-29'), true);
});

test('朝だけ7日分：1/4 朝から 1/10 朝まで7回', () => {
  const p = makePlan(regular());
  assert.deepEqual(p.first, { date: '2027-01-04', slot: 'morning' });
  assert.deepEqual(p.last, { date: '2027-01-10', slot: 'morning' });
  assert.equal(p.count, 7);
  assert.equal(p.total, 7);
});

test('朝・晩、晩から開始：最後は8日目の朝', () => {
  const p = makePlan(regular({ slots: ['morning', 'evening'], days: 7, total: null, startSlot: 'evening' }));
  assert.deepEqual(p.first, { date: '2027-01-04', slot: 'evening' });
  assert.deepEqual(p.last, { date: '2027-01-11', slot: 'morning' });
  assert.equal(p.count, 14);
});

test('朝だけの薬を晩から開始すると翌日の朝が初回', () => {
  const p = makePlan(regular({ startSlot: 'evening' }));
  assert.deepEqual(p.first, { date: '2027-01-05', slot: 'morning' });
  assert.deepEqual(p.last, { date: '2027-01-11', slot: 'morning' });
});

test('日数と総量が合わなければ拒否', () => {
  assert.throws(() => makePlan(regular({ days: 7, total: 8 })), /合いません/);
});

test('within は期間の内外を判定する', () => {
  const p = makePlan(regular());
  assert.equal(within(p, '2027-01-04', 'morning'), true);
  assert.equal(within(p, '2027-01-10', 'morning'), true);
  assert.equal(within(p, '2027-01-11', 'morning'), false);
  assert.equal(within(p, '2027-01-03', 'morning'), false);
});

test('残量は総量から記録済みの量を引く', () => {
  const m = regular();
  const logs = [1, 2, 3].map((n) => ({ medicineId: 1, date: '2027-01-0' + (3 + n), slot: 'morning', dose: 1, unit: '錠', version: 1 }));
  assert.deepEqual(inventory(m, logs), { status: 'ok', left: 4 });
});

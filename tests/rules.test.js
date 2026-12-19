// rules.js（1日の区切り・予定・飲み忘れ判定）の今の動作を記録する試験。TZ=Asia/Tokyo で実行する。
import test from 'node:test';
import assert from 'node:assert/strict';
import { todayKey, scheduledItems, missedToday, dayMark, visibleSlots, DEFAULT_DEADLINES } from '../js/rules.js';
import { regular } from './helpers.js';

const at = (s) => new Date(s + '+09:00');

test('1日の区切りは朝3時', () => {
  assert.equal(todayKey(at('2027-01-05T02:59:00')), '2027-01-04');
  assert.equal(todayKey(at('2027-01-05T03:00:00')), '2027-01-05');
});

test('予定は処方期間の中だけ', () => {
  const meds = [regular()];
  assert.equal(scheduledItems(meds, '2027-01-03').length, 0);
  assert.equal(scheduledItems(meds, '2027-01-04').length, 1);
  assert.equal(scheduledItems(meds, '2027-01-10').length, 1);
  assert.equal(scheduledItems(meds, '2027-01-11').length, 0);
});

test('時間帯の順に並ぶ', () => {
  const meds = [regular({ id: 1, slots: ['evening'] }), regular({ id: 2, slots: ['morning'] })];
  assert.deepEqual(scheduledItems(meds, '2027-01-05').map((i) => i.slot), ['morning', 'evening']);
  assert.deepEqual(visibleSlots(meds, '2027-01-05'), ['morning', 'evening']);
});

test('締め時刻を過ぎて記録がなければ飲み忘れ', () => {
  const meds = [regular()];
  assert.deepEqual(missedToday(meds, [], at('2027-01-05T10:00:00'), DEFAULT_DEADLINES), {});
  assert.equal(missedToday(meds, [], at('2027-01-05T10:01:00'), DEFAULT_DEADLINES).morning.length, 1);
  const taken = [{ medicineId: 1, date: '2027-01-05', slot: 'morning' }];
  assert.deepEqual(missedToday(meds, taken, at('2027-01-05T10:01:00'), DEFAULT_DEADLINES), {});
});

test('中止した時間帯から先は予定に入らない', () => {
  const meds = [regular({ slots: ['morning', 'evening'], days: 7, total: null, stopDate: '2027-01-06', stopSlot: 'evening' })];
  assert.equal(scheduledItems(meds, '2027-01-06').length, 1);
  assert.equal(scheduledItems(meds, '2027-01-07').length, 0);
});

test('カレンダーの印', () => {
  const meds = [regular()];
  const now = at('2027-01-06T12:00:00');
  assert.equal(dayMark(meds, [], '2027-01-05', now), 'missed');
  assert.equal(dayMark(meds, [{ medicineId: 1, date: '2027-01-05', slot: 'morning' }], '2027-01-05', now), 'all');
  assert.equal(dayMark(meds, [], '2027-01-08', now), 'future');
  assert.equal(dayMark(meds, [], '2027-01-20', now), 'none');
});

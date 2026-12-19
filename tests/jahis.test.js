// jahis.js（お薬手帳QRの解析と候補作成）の今の動作を記録する試験。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJahis, parseUsage, toCandidates, parseJahisDate } from '../js/jahis.js';
import { jahisText } from './helpers.js';

test('和暦と西暦の日付', () => {
  assert.equal(parseJahisDate('20261218'), '2026-12-18');
  assert.equal(parseJahisDate('R081218'), '2026-12-18');
  assert.equal(parseJahisDate('20260230'), null);
});

test('用法から時間帯を読む', () => {
  assert.deepEqual(parseUsage('1日1回朝食後').slots, ['morning']);
  assert.deepEqual(parseUsage('1日3回毎食後').slots, ['morning', 'noon', 'evening']);
  assert.deepEqual(parseUsage('1日2回朝夕食後').slots, ['morning', 'evening']);
  assert.equal(parseUsage('1日1回寝る前').certain, true);
  assert.equal(parseUsage('1日3回朝食後').certain, false); // 回数と時間帯の数が合わない
});

test('毎日の薬は登録候補になる', () => {
  const text = jahisText(['201,1,試験錠5mg,1,錠,1', '301,1,1日1回朝食後,7,日分,1']);
  const [c] = toCandidates(parseJahis(text), '2027-01-04');
  assert.equal(c.name, '試験錠5mg');
  assert.deepEqual(c.slots, ['morning']);
  assert.equal(c.dose, 1);
  assert.equal(c.days, 7);
  assert.equal(c.total, 7);
  assert.equal(c.needsReview, false);
  assert.equal(c.include, true);
});

test('1日量を回数で割って1回量にする', () => {
  const text = jahisText(['201,1,試験錠,3,錠,1', '301,1,1日3回毎食後,5,日分,1']);
  const [c] = toCandidates(parseJahis(text), '2027-01-04');
  assert.equal(c.dose, 1);
  assert.equal(c.total, 15);
});

test('「隔日」は2日ごとの候補になる（要確認・初めは登録の印なし）', () => {
  const text = jahisText(['201,1,試験錠,1,錠,1', '301,1,1日1回朝食後 隔日,7,日分,1']);
  const [c] = toCandidates(parseJahis(text), '2027-01-04');
  assert.equal(c.unsupported, false);
  assert.equal(c.intervalDays, 2);
  assert.deepEqual(c.slots, ['morning']);
  assert.equal(c.needsReview, true);
  assert.ok(c.reviewReasons.includes('数日おきに飲む薬です。開始日と飲む日の数を確認してください。'));
  assert.equal(c.include, false);
});

test('頓服は要確認', () => {
  const text = jahisText(['201,1,試験頓服錠,1,錠,1', '301,1,疼痛時,5,回分,3']);
  const [c] = toCandidates(parseJahis(text), '2027-01-04');
  assert.equal(c.kind, 'prn');
  assert.equal(c.needsReview, true);
});

test('患者情報は候補に入らない', () => {
  const text = jahisText(['201,1,試験錠,1,錠,1', '301,1,1日1回朝食後,7,日分,1']);
  assert.equal(JSON.stringify(toCandidates(parseJahis(text), '2027-01-04')).includes('シケンタロウ'), false);
});

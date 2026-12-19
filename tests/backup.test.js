// backup.js（控えの検査）の今の動作を記録する試験。
import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareBackup, reviewIssues } from '../js/backup.js';
import { regular } from './helpers.js';

const backup = (over = {}) => ({
  app: 'okusuri-check', format: 2, revision: 3, exportedAt: '2027-01-04T00:00:00.000Z',
  medicines: [regular()], intakes: [], settings: {}, ...over,
});

test('正しい控えは読める（形式 3 として扱う）', async () => {
  const data = await prepareBackup(backup({ format: 3 }));
  assert.equal(data.medicines.length, 1);
  assert.equal(data.format, 3);
});

test('形式 2（v2.0）の控えも読める', async () => {
  const data = await prepareBackup(backup({ format: 2 }));
  assert.equal(data.medicines.length, 1);
  assert.equal(data.format, 3);
});

test('別のアプリの控えや未知の形式は拒否', async () => {
  await assert.rejects(prepareBackup(backup({ app: 'other' })));
  await assert.rejects(prepareBackup(backup({ format: 9 })));
  await assert.rejects(prepareBackup(backup({ format: 4 })));
});

test('処方期間外の記録は要確認になる', async () => {
  const intake = {
    id: 1, medicineId: 1, date: '2027-01-20', slot: 'morning', recordedAt: '2027-01-20T00:00:00.000Z',
    takenAt: '2027-01-20T00:00:00.000Z', version: 1, name: '試験薬A', unit: '錠', dose: 1,
  };
  const data = await prepareBackup(backup({ intakes: [intake] }));
  assert.equal(reviewIssues(data).length, 1);
});

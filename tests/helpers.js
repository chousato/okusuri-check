// 試験用の薬データを作る小道具。アプリ本体からは使わない。
export function regular(over = {}) {
  return {
    id: 1, version: 1, name: '試験薬A', kind: 'regular', slots: ['morning'], dose: 1, unit: '錠',
    days: 7, total: 7, startDate: '2027-01-04', startSlot: 'morning', ...over,
  };
}
export function jahisText(rows) {
  return ['JAHISTC08,1', '1,シケンタロウ,1,19500101', '5,20261218,1', '11,試験薬局', ...rows].join('\r\n');
}

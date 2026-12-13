// 薬の用量は 10 万分の 1 単位で扱い、端数を切り捨てない。
export const SLOTS = ['morning', 'noon', 'evening', 'bedtime'];
export const SCALE = 100000;
export function units(value) {
  const s = String(value);
  if (!/^\d+(?:\.\d{1,5})?$/.test(s)) throw Error('量は小数5桁までの正の数で入力してください。');
  const [whole, fraction = ''] = s.split('.');
  const n = Number(whole + fraction.padEnd(5, '0'));
  if (!Number.isSafeInteger(n) || n <= 0 || Math.round(Number(s)*SCALE) !== n) throw Error('量の範囲を確認してください。');
  return n;
}
export function doseAt(m, slot) {
  return m.doses ? m.doses[slot] : m.dose;
}
export function validDate(key) {
  if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(key)) return false;
  const d = new Date(key+'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0,10) === key;
}
export function plus(date, days) {
  const d = new Date(date+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()+days);
  if (d.getUTCFullYear()>9999) throw Error('終了日が範囲外です。');
  return d.toISOString().slice(0,10);
}
export function makePlan(m) {
  if (m.kind !== 'regular' || !validDate(m.startDate)) throw Error('開始日を確認してください。');
  const start = SLOTS.indexOf(m.startSlot);
  if (start < 0) throw Error('開始する時間帯を選んでください。');
  const slots = SLOTS.filter(s=>m.slots?.includes(s));
  if (!slots.length || slots.length !== m.slots.length) throw Error('飲む時間を確認してください。');
  if (!m.unit?.trim()) throw Error('単位を選んでください。');
  const doses = slots.map(s => units(doseAt(m,s)));
  if (doses.some(x=>x>=1000000*SCALE)) throw Error('1回の量が大きすぎます。');
  const daily = doses.reduce((a,b)=>a+b,0);
  if (m.days != null && (!Number.isInteger(m.days) || m.days<1 || m.days>3660)) throw Error('日数は1〜3660の整数で入力してください。');
  if (m.days == null && m.total == null) throw Error('処方日数または総量を入れてください。');
  const total = m.total == null ? m.days*daily : units(m.total);
  if (m.days != null && total !== daily*m.days) throw Error('処方日数と総量が合いません。1回量・回数・単位を確認してください。');
  if (total > daily*3660 || units(total/SCALE)!==total) throw Error('総量が範囲外です。');
  let offset = slots.findIndex(s=>SLOTS.indexOf(s)>=start);
  if (offset<0) offset=slots.length;
  // 一周期の総量は開始枠によらない。残った端数だけを初回から順番に割り当てる。
  let count = Math.floor(total/daily)*slots.length;
  let rest = total % daily;
  while (rest>0) { rest-=doses[(offset+count)%slots.length]; count++; }
  if (rest!==0) throw Error('最後の1回に必要な量と総量が合いません。');
  const point = i => ({date:plus(m.startDate,Math.floor(i/slots.length)),slot:slots[i%slots.length]});
  return {first:point(offset),last:point(offset+count-1),count,total:total/SCALE};
}
export function within(plan,date,slot) {
  const i=SLOTS.indexOf(slot);
  return (date>plan.first.date || (date===plan.first.date && i>=SLOTS.indexOf(plan.first.slot))) &&
         (date<plan.last.date || (date===plan.last.date && i<=SLOTS.indexOf(plan.last.slot)));
}
export function remaining(m, logs) {
  if (m.legacy || m.total==null) return null;
  let left=units(m.total);
  for (const record of logs) {
    if(record.medicineId!==m.id) continue;
    if(record.dose==null || m.unit!==record.unit) return null;
    left-=units(record.dose);
  }
  return left<0 ? null : left/SCALE;
}
// Array.prototype.findLast は iOS 15.3 以前にないため、同じ働きを自前で行う。
export function lastOf(rows, fn) {
  for (let i = (rows?.length ?? 0) - 1; i >= 0; i--) if (fn(rows[i])) return rows[i];
  return undefined;
}
export function versionOn(m, date) {
  if (!m.effectiveFrom || m.effectiveFrom<=date) return m;
  return lastOf(m.history, v=>!v.effectiveFrom || v.effectiveFrom<=date);
}
export function revise(old, next, date) {
  const {history=[],photo,...before}=old;
  if (old.effectiveFrom && date<old.effectiveFrom) throw Error('端末の日付を確認してください。');
  return {...next,id:old.id,version:(old.version||1)+1,effectiveFrom:date,
    history:[...history,before],createdAt:old.createdAt,updatedAt:new Date().toISOString()};
}

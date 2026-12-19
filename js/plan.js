// 薬の用量は 10 万分の 1 単位で扱い、端数を切り捨てない。
export const SLOTS = ['morning', 'noon', 'evening', 'bedtime'];
export const SCALE = 100000;
// 食事との関係（食前・食後など）。寝る前には付けない。値の並びは画面の選択肢の順。
export const MEAL_SLOTS = ['morning', 'noon', 'evening'];
export const TIMINGS = ['before', 'justBefore', 'after', 'justAfter', 'between'];
export const TIMING_LABEL = { before: '食前', justBefore: '食直前', after: '食後', justAfter: '食直後', between: '食間' };
// 同じ時間帯の中で飲む順（食直前 → 食前 → 指定なし → 食直後 → 食後 → 食間）
const TIMING_ORDER = ['justBefore', 'before', null, 'justAfter', 'after', 'between'];
export function timingOf(m, slot) {
  return TIMINGS.includes(m?.timings?.[slot]) && MEAL_SLOTS.includes(slot) ? m.timings[slot] : null;
}
export function timingRank(m, slot) {
  return TIMING_ORDER.indexOf(timingOf(m, slot));
}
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
  // 飲む間隔（k日ごと）。1 は毎日。days は「飲む日の数」なので総量の式は毎日と同じ。
  const k = m.intervalDays ?? 1;
  if (!Number.isInteger(k) || k < 1 || k > 30) throw Error('飲む間隔は1〜30日の整数で選んでください。');
  if (k >= 2 && !slots.includes(m.startSlot)) throw Error('数日おきの薬は、飲む時間帯の中から開始する時間帯を選んでください。');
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
  const point = i => ({date:plus(m.startDate,k*Math.floor(i/slots.length)),slot:slots[i%slots.length]});
  return {first:point(offset),last:point(offset+count-1),count,total:total/SCALE,startDate:m.startDate,intervalDays:k};
}
/** 2つの日付の差（日数）。b が後なら正 */
export function dayDiff(a, b) {
  return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/864e5);
}
/** 数日おきの薬で、その日が飲む日か（開始日から k日ごと）。毎日の薬は常に true */
export function dosingDay(plan, date) {
  const k = plan.intervalDays ?? 1;
  return k < 2 || dayDiff(plan.startDate, date) % k === 0;
}
export function within(plan,date,slot) {
  const i=SLOTS.indexOf(slot);
  return (date>plan.first.date || (date===plan.first.date && i>=SLOTS.indexOf(plan.first.slot))) &&
         (date<plan.last.date || (date===plan.last.date && i<=SLOTS.indexOf(plan.last.slot))) &&
         dosingDay(plan, date);
}
/** date 以降で最初に飲む日（処方期間内）。なければ null */
export function nextDosingDate(plan, date) {
  if (date < plan.first.date) return plan.first.date;
  const k = plan.intervalDays ?? 1;
  const r = dayDiff(plan.startDate, date) % k;
  const next = r === 0 ? date : plus(date, k - r);
  return next <= plan.last.date ? next : null;
}
/** 飲む日を最初から n日分（処方期間内だけ） */
export function dosingDates(plan, n) {
  const out = [];
  for (let d = plan.first.date; out.length < n && d && d <= plan.last.date; d = nextDosingDate(plan, plus(d, 1))) out.push(d);
  return out;
}
// 今の総量が数え始める処方。定時薬は開始日を変えた編集、頓服は総量を変えた編集から数え直す。
// 該当する編集がなければ null（その薬の記録をすべて数える）。
export function course(m) {
  const versions=[...(m.history||[]),m];
  for (let i=versions.length-1; i>0; i--) {
    const cur=versions[i], prev=versions[i-1];
    if (cur.kind!==prev.kind || (cur.kind==='regular' ? cur.startDate!==prev.startDate : cur.total!==prev.total))
      return cur.kind==='regular' ? {date:m.startDate} : {date:cur.effectiveFrom, version:cur.version};
  }
  return null;
}
function inCourse(c, record) {
  if (!c) return true;
  if (c.version!=null && record.version!=null) return record.version>=c.version;
  return record.date>=c.date;
}
// 同じ薬IDの処方総量は編集後の値を使い、今の処方で記録した分を当時の実績量で引く。
export function inventory(m, logs, nextDose=null, nextUnit=m.unit) {
  if (m.legacy || m.total==null) return {status:'unknown',reason:'総量未設定'};
  let left=units(m.total);
  const c=course(m);
  for (const record of logs) {
    if(record.medicineId!==m.id || !inCourse(c,record)) continue;
    if(record.dose==null) return {status:'unknown',reason:'過去の量が不明'};
    if(m.unit!==record.unit) return {status:'unknown',reason:'過去の記録と単位が異なります'};
    try { left-=units(record.dose); }
    catch { return {status:'unknown',reason:'過去の量を換算できません'}; }
    if(!Number.isSafeInteger(left)) return {status:'over',left:null};
  }
  if(left<0) return {status:'over',left:left/SCALE};
  if(nextUnit!==m.unit) return {status:'unknown',reason:'今回の処方と単位が異なります'};
  if(nextDose!=null && units(nextDose)>left) return {status:'short',left:left/SCALE};
  return {status:'ok',left:left/SCALE};
}
export function remaining(m, logs) {
  return inventory(m,logs).left ?? null;
}
export function stockNotice(m, stock) {
  if(stock.status==='unknown') return '推定残量は不明（'+stock.reason+'）';
  if(stock.status==='over') return '記録済みの量が処方総量を超過しています'+
    (stock.left===null?'':'（'+(-stock.left)+m.unit+'超過）');
  return '推定残量 '+stock.left+m.unit+(stock.status==='short'?'（今回の1回量に不足）':'');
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
export function intakeVersion(m, record) {
  if(record.version==null) return versionOn(m,record.date) || m;
  return m.version===record.version ? m : m.history?.find(v=>v.version===record.version);
}
// 中止の指定（stopDate・stopSlot・pauses）は処方の版とは別に持つ。内容の編集では引き継ぐ。
export const STOP_KEYS = ['stopDate', 'stopSlot', 'pauses'];
export function revise(old, next, date) {
  const {history=[],photo,...before}=old;
  if (old.effectiveFrom && date<old.effectiveFrom) throw Error('端末の日付を確認してください。');
  const keep={};
  for (const key of STOP_KEYS) if (old[key]!==undefined && !(key in next)) keep[key]=old[key];
  return {...next,...keep,id:old.id,version:(old.version||1)+1,effectiveFrom:date,
    history:[...history,before],createdAt:old.createdAt,updatedAt:new Date().toISOString()};
}

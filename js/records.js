import { todayKey, scheduledItems, checkPrn, checkRegular, prnMeds } from './rules.js';
import { inventory, stockNotice, validDate, SLOTS } from './plan.js';

// crypto.randomUUID は iOS 15.3 以前にないため、乱数から同じ形式（UUID v4）を作る。
export function randomId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const x = Array.from(b, (v) => v.toString(16).padStart(2, '0')).join('');
  return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join('-');
}
export function nextId(rows) {
  const id=rows.reduce((max,x)=>Math.max(max,x.id),0)+1;
  if(!Number.isSafeInteger(id)) throw Error('データ番号が上限です。');
  return id;
}
export function ackKey(m,slot) {return [m.id,slot,m.version||1].join('-');}
// UTCは間隔計算に使い、表示用にはその日時に端末で適用された時差を残す。
export function localStamp(time) {
  const offsetMinutes=-time.getTimezoneOffset() || 0;
  const local=new Date(+time+offsetMinutes*60000).toISOString().slice(0,-1);
  let timeZone=null;
  try { timeZone=Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { /* 時差は保持する */ }
  return {local,offsetMinutes,timeZone};
}
export function assessIntake(data, {id,date,slot,at,fromToday}, now=new Date()) {
  const {medicines,intakes}=data;
  if (date>todayKey(now) || (fromToday && date!==todayKey(now))) throw Error('日付が変わりました。今日の画面を開き直してください。');
  const time=at??(fromToday?now:null);
  if(time && (!Number.isFinite(+time) || time>now || todayKey(time)!==date)) throw Error('実際の日時と記録する日を確認してください。');
  const source=medicines.find(m=>m.id===id);
  const warnings=[];
  let med;
  if(slot) {
    med=scheduledItems(medicines,date).find(i=>i.med.id===id && i.slot===slot)?.med;
    if(!med) throw Error('予定が変更されています。');
    if(!checkRegular(intakes,id,date,slot).ok) throw Error('すでに記録があります。');
  } else {
    med=prnMeds(medicines,date).find(m=>m.id===id);
    if(!med || !time) throw Error('頓服の日時を確認してください。');
    const result=checkPrn(med,intakes,time,source);
    if(result.reason==='duplicate') throw Error('同じ薬・同じ時刻の頓服は重ねて記録できません。');
    if(result.reason==='max') throw Error('登録した1日の上限（'+result.max+'回）に達しています。');
    warnings.push(...result.warnings);
  }
  const stock=med.dose==null ? {status:'unknown',reason:'今回の量が不明'} : inventory(source,intakes,med.dose,med.unit);
  if(stock.status!=='ok' && source.total!=null) warnings.push(stockNotice(source,stock));
  return {med,time,warnings};
}
export function addIntake(data, input, now=new Date()) {
  const {id,date,slot}=input;
  const {med,time,warnings}=assessIntake(data,input,now);
  if(warnings.length && input.confirmed!==true) throw Error(warnings.join('　')+' 実際に服用済みか再確認してください。');
  data.intakes.push({id:nextId(data.intakes),medicineId:id,date,slot,recordedAt:now.toISOString(),takenAt:time?.toISOString()??null,
    recordedLocal:localStamp(now),takenLocal:time?localStamp(time):null,
    version:med.version||1,name:med.name,unit:med.unit??'',dose:med.dose??null});
}
export function removeIntake(data,record) {
  const {settings,intakes}=data;
  const n=intakes.findIndex(x=>x.id===record.id && x.medicineId===record.medicineId && x.date===record.date && x.slot===record.slot && x.takenAt===record.takenAt);
  if(n<0) throw Error('記録が変わりました。表示を更新してください。');
  intakes.splice(n,1);
  const ack=settings.ack?.[record.date];
  if (ack) for(const k of Object.keys(ack)) if(k.startsWith(record.medicineId+'-'+record.slot+'-')) delete ack[k];
}
// 削除した薬の番号は settings.removed に残し、新しい薬には使わない（古い記録や別画面の記録と混同しないため）。
export function nextMedicineId(data) {
  return nextId([...data.medicines,...(data.settings?.removed||[]).map(id=>({id}))]);
}
function findMedicine(data,id) {
  const m=data.medicines.find(x=>x.id===id);
  if(!m) throw Error('この薬は見つかりません。表示を更新してください。');
  return m;
}
// 完全削除：薬（写真・処方履歴・中止情報を含む）、その薬の全実績、飲み忘れ確認の印を1回の保存でまとめて消す。
export function removeMedicine(data,id) {
  findMedicine(data,id);
  data.medicines=data.medicines.filter(m=>m.id!==id);
  data.intakes=data.intakes.filter(i=>i.medicineId!==id);
  const ack=data.settings.ack;
  if(ack) for(const [date,marks] of Object.entries(ack)) {
    for(const key of Object.keys(marks)) if(key.startsWith(id+'-')) delete marks[key];
    if(!Object.keys(marks).length) delete ack[date];
  }
  data.settings.removed=[...new Set([...(data.settings.removed||[]),id])].sort((a,b)=>a-b);
}
// 指定日時からの中止。処方の版や実績は書き換えない。定時薬は時間帯も指定し、頓服は日付だけ。
export function stopMedicine(data,id,date,slot) {
  const m=findMedicine(data,id);
  if(!validDate(date)) throw Error('中止する日を確認してください。');
  if(m.kind==='regular') {
    if(!SLOTS.includes(slot)) throw Error('中止する時間帯を選んでください。');
    m.stopSlot=slot;
  } else delete m.stopSlot;
  m.stopDate=date;
  m.updatedAt=new Date().toISOString();
}
// 中止の取り消し：中止の指定だけを外し、元の処方期間・量のまま予定を戻す。
export function cancelStop(data,id) {
  const m=findMedicine(data,id);
  if(!m.stopDate) throw Error('この薬は中止されていません。表示を更新してください。');
  delete m.stopDate;delete m.stopSlot;
  m.updatedAt=new Date().toISOString();
}
// 今日から再開：中止していた期間は中止のまま残し、今日から元の処方期間内の予定に戻す。
export function resumeMedicine(data,id,today) {
  const m=findMedicine(data,id);
  if(!m.stopDate) throw Error('この薬は中止されていません。表示を更新してください。');
  if(m.stopDate<today) m.pauses=[...(m.pauses||[]),{date:m.stopDate,slot:m.kind==='regular'?m.stopSlot||'morning':null,until:today}];
  delete m.stopDate;delete m.stopSlot;
  m.updatedAt=new Date().toISOString();
}
export function registerBatch(data,values) {
  const timestamp=new Date().toISOString();
  let id=nextMedicineId(data);
  const batchId=randomId();
  for(const v of values) {
    data.medicines.push({...v,id:id++,batchId,version:1,createdAt:timestamp,updatedAt:timestamp});
  }
}

import { todayKey, scheduledItems, checkPrn, checkRegular, prnMeds } from './rules.js';
import { remaining } from './plan.js';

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
export function addIntake(data, {id,date,slot,at,fromToday}, now=new Date()) {
  const {medicines,intakes}=data;
  if (date>todayKey(now) || (fromToday && date!==todayKey(now))) throw Error('日付が変わりました。今日の画面を開き直してください。');
  const time=fromToday?now:at;
  if(time && (!Number.isFinite(+time) || time>now || todayKey(time)!==date)) throw Error('実際の日時と記録する日を確認してください。');
  let med;
  if(slot) {
    med=scheduledItems(medicines,date).find(i=>i.med.id===id && i.slot===slot)?.med;
    if(!med) throw Error('予定が変更されています。');
    if(!checkRegular(intakes,id,date,slot).ok) throw Error('すでに記録があります。');
  } else {
    med=prnMeds(medicines,date).find(m=>m.id===id);
    if(!med || !time) throw Error('頓服の日時を確認してください。');
    const result=checkPrn(med,intakes,time);
    if(!result.ok) throw Error(result.reason==='max'?'登録した1日の上限に達しています。':'前後の記録との間隔が登録した時間より短くなります。');
    const left=remaining(med,intakes);
    if(left!==null && med.dose>left) throw Error('今回の推定残量を超えます。記録と処方内容をご確認ください。');
  }
  intakes.push({id:nextId(intakes),medicineId:id,date,slot,recordedAt:now.toISOString(),takenAt:time?.toISOString()??null,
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
export function registerBatch(data,values) {
  const timestamp=new Date().toISOString();
  let id=nextId(data.medicines);
  const batchId=randomId();
  for(const v of values) {
    data.medicines.push({...v,id:id++,batchId,version:1,createdAt:timestamp,updatedAt:timestamp});
  }
}

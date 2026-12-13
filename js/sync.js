// 最後にファイルと一致した状態を基準にして、片側の取消も反映する。
import {inventory,intakeVersion,STOP_KEYS} from './plan.js';
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
// 中止・取消・再開は処方の版を増やさない。中止の指定だけが片側で変わった場合は、実績と同じく自動でまとめる。
const core=m=>Object.fromEntries(Object.entries(m).filter(([k])=>![...STOP_KEYS,'updatedAt'].includes(k)));
const stopOf=m=>JSON.stringify(STOP_KEYS.map(k=>m[k]??null));
function key(i){return i.slot?i.date+'/'+i.slot:'prn/'+Date.parse(i.takenAt);}
function indexes(data){
  const result=new Map();
  for(const med of data.medicines)result.set(med.id,{med,logs:[]});
  for(const row of data.intakes)result.get(row.medicineId).logs.push(row);
  return result;
}
const mapLogs=group=>new Map(group.logs.map(i=>[key(i),i]));
function next(rows){return rows.reduce((n,r)=>Math.max(n,r.id),0)+1;}
function overlap(group,a,b){
  const left=new Set(a.logs.map(key)),right=new Set(b.logs.map(key));
  const onlyA=group.logs.filter(i=>!right.has(key(i)));
  const onlyB=group.logs.filter(i=>!left.has(key(i)));
  if(!onlyA.length||!onlyB.length)return false;
  const {med,logs}=group;
  if(med.total!=null&&inventory(med,logs).status!=='ok')return true;
  const prns=logs.filter(i=>!i.slot).sort((x,y)=>Date.parse(x.takenAt)-Date.parse(y.takenAt));
  if(!prns.length)return false;
  const counts=new Map();
  for(const row of prns)counts.set(row.date,(counts.get(row.date)||0)+1);
  for(let j=0;j<prns.length;j++){
    const i=prns[j],p=prns[j-1],m=intakeVersion(med,i)||med;
    if(m.maxPerDay&&counts.get(i.date)>m.maxPerDay)return true;
    if(!p)continue;
    const gap=Date.parse(i.takenAt)-Date.parse(p.takenAt);
    if(gap<=300000||gap<3600000*Math.max(m.minIntervalHours||0,intakeVersion(med,p)?.minIntervalHours||0))return true;
  }
  return false;
}
export async function merge(base,local,remote,choose){
  const out={...remote,medicines:[],intakes:[],settings:{}};
  delete out.sha256;delete out.fileRevision;
  const empty={medicines:[],intakes:[],settings:{}};
  const [B,L,R]=[base||empty,local,remote].map(indexes);
  // 削除済みの番号は、どちらの画面で削除したものも再利用しない。
  const removed=new Set([...(local.settings.removed||[]),...(remote.settings.removed||[])]);
  let mid=Math.max(next(local.medicines),next(remote.medicines),next([...removed].map(id=>({id}))));
  let iid=Math.max(next(local.intakes),next(remote.intakes));
  const used=new Set();
  function add(g,id){
    if(!g)return;
    const med={...g.med,id};
    if(med.history)med.history=med.history.map(v=>({...v,id}));
    out.medicines.push(med);
    for(const i of g.logs){
      const rid=used.has(i.id)?iid++:i.id;
      used.add(rid);out.intakes.push({...i,id:rid,medicineId:id});
    }
  }
  async function pick(b,l,r,label){
    if(equal(l,r))return l;
    if(base&&equal(l,b))return r;
    if(base&&equal(r,b))return l;
    const choice=await choose(label,l,r);
    if(choice!=='local'&&choice!=='remote')throw Object.assign(Error('統合を保留しました。両方の控えを保存しています。'),{deferred:true});
    return choice==='local'?l:r;
  }
  for(const id of new Set([...R.keys(),...L.keys()])){
    const b=B.get(id),l=L.get(id),r=R.get(id);
    const label=(l||r).med.name+' の処方と記録';
    if(!b&&l&&r&&l.med.batchId&&r.med.batchId&&l.med.batchId!==r.med.batchId&&l.med.name!==r.med.name){
      add(r,id);add(l,mid++);continue;
    }
    // 片側で処方を改訂し、他方ではその旧版の実績だけ増えた場合も両方残す。
    const extendsBase=m=>b&&m.version>b.med.version&&m.history?.some(v=>{
      const {photo,history,...prior}=b.med;
      return equal(v,prior);
    });
    const stopOnly=l&&r&&b&&equal(core(l.med),core(b.med))&&equal(core(r.med),core(b.med))&&
      (stopOf(l.med)===stopOf(b.med)||stopOf(r.med)===stopOf(b.med));
    const compatible=l&&r&&(equal(l.med,r.med)||stopOnly||
      (equal(l.med,b?.med)&&extendsBase(r.med))||(equal(r.med,b?.med)&&extendsBase(l.med)));
    if(!compatible){
      add(await pick(b,l,r,label),id);continue;
    }
    const [bm,lm,rm]=[b||{logs:[]},l,r].map(mapLogs);
    const g={med:stopOnly&&!equal(l.med,r.med)?(stopOf(l.med)!==stopOf(b.med)?l.med:r.med):extendsBase(l.med)?l.med:r.med,logs:[]};
    for(const k of new Set([...rm.keys(),...lm.keys()])){
      const row=await pick(bm.get(k),lm.get(k),rm.get(k),r.med.name+' '+(lm.get(k)||rm.get(k)).date+' の記録');
      if(row)g.logs.push(row);
    }
    if(overlap(g,l,r)){
      const answer=await choose(label+'（間隔・回数・残量を確認）',l,r,true);
      if(!['local','remote','both'].includes(answer))throw Object.assign(Error('統合を保留しました。'),{deferred:true});
      add(answer==='both'?g:answer==='local'?l:r,id);
    }else add(g,id);
  }
  const deadlines=await pick(base?.settings.deadlines,local.settings.deadlines,remote.settings.deadlines,'お知らせ時刻');
  if(deadlines)out.settings.deadlines=deadlines;
  // 確認印が異なるときは警告を再表示する。
  out.settings.ack=equal(local.settings.ack,remote.settings.ack)?local.settings.ack||{}:{};
  // 利用者が残す側を選んで復活させた薬は、削除済みの一覧から外す。
  for(const m of out.medicines)removed.delete(m.id);
  if(removed.size)out.settings.removed=[...removed].sort((a,b)=>a-b);
  out.intakes.sort((a,b)=>a.id-b.id);out.medicines.sort((a,b)=>a.id-b.id);
  return out;
}

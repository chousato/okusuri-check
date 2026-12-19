// 起動と画面の切り替え。記録はすべて端末の中（db.js）に保存する。
import { add, message } from './ui.js';
import { ackKey } from './records.js';
import * as db from './db.js';
import * as files from './filestore.js';
import { DEFAULT_DEADLINES, SLOTS, SLOT_LABEL, dateKey, missedToday, todayKey } from './rules.js';
import { alertBox, clear, h, toast } from './ui.js';
import { renderToday } from './screens/today.js';
import { renderCalendar } from './screens/calendar.js';
import { renderDay } from './screens/day.js';
import { renderMeds } from './screens/meds.js';
import { renderMedEdit } from './screens/medform.js';
import { renderQrScan, renderQrConfirm, clearScan } from './screens/qrscan.js';
import { renderOcrScan, renderOcrConfirm, clearOcr } from './screens/ocrscan.js';
import { renderSettings } from './screens/settings.js';

/** 画面が使う記録の写し（書き込んだら reload() で読み直す） */
export const state = {
  meds: [],
  intakes: [],
  deadlines: { ...DEFAULT_DEADLINES },
  ack: {},
};

let writing=false;
const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('okusuri-check-v2'):null;

import {seal,verify,checkSize,sizeOf,MAX_BYTES,zoneChange} from './integrity.js';
import {merge} from './sync.js';
import {reviewIssues} from './backup.js';
import {confirmBox} from './ui.js';
const fs=files.fileState;
const locked=fn=>navigator.locks?.request?navigator.locks.request('okusuri-pc-sync',fn):fn();

function display(data,knownBytes){
  if(data.revision<state.revision)return;
  state.bytes=knownBytes??sizeOf(data);
  Object.assign(state,{meds:data.medicines,intakes:data.intakes,revision:data.revision,
    deadlines:{...DEFAULT_DEADLINES,...data.settings.deadlines},ack:data.settings.ack||{}});
}
export async function reload(){display(await db.exportAll());}
function showFileWarning(){
  const box=document.getElementById('filewarn'),status=document.getElementById('status');
  const pct=100*state.bytes/MAX_BYTES;
  const notices=[];
  let label=fs.mode?'PCに保存済み':'端末に保存済み',level='ok';
  if(fs.mode){
    if(fs.backupPending){label='記録は保存済み・自動バックアップ再試行中';level='wait';notices.push('本体とは別に控えの作成を再試行します。空き容量をご確認ください。');}
    if(!fs.ok||(fs.dirty&&!fs.paused)){label=fs.dirty?'ファイル未保存':'PCとの接続なし';level='error';notices.push('「修正版を起動.cmd」を開き、保存先を確認してください。'+(fs.error||''));}
    if(fs.paused){label='PCとの統合待ち';level='error';notices.push('記録はこの画面に保存されます。設定の「再同期」でPCの記録とまとめてください。');}
    if(fs.broken){label='記録ファイル異常';level='error';notices.push('PCへの保存を停止中です。設定から正常な控えを復元してください。');}
  }
  if(writing&&!fs.broken&&!fs.paused){label='保存・照合中';level='wait';}
  if(pct>=80)notices.push('使用量が'+(pct>=90?'90':'80')+'%に達しました。設定で残り容量をご確認ください。');
  status.dataset.level=level;
  if(status.textContent!==label)status.textContent=label;
  box.hidden=!notices.length;box.textContent=notices.join(' ');
  const details=document.getElementById('file-detail');
  if(details)details.textContent=label+'　'+(fs.path||'起動ウィンドウを確認してください。');
}

async function finish(local,rev){
  if(!await db.synced(local.revision))throw Error('別の画面で変更されました。再同期します。');
  Object.assign(fs,{revision:rev,dirty:false,broken:false,paused:false,ok:true,error:''});
}
async function validated(raw){
  await verify(raw);
  const data=await db.prepareBackup(raw);
  delete data.sha256;delete data.integrity;delete data.fileRevision;
  checkSize(data);return data;
}
async function choose(label,l,r,both){
  function explain(v){
    if(!v)return '記録なし';
    if(v.med)return [v.med.name,'版'+v.med.version,v.med.startDate,v.med.stopDate?'中止 '+v.med.stopDate+(v.med.stopSlot?' '+SLOT_LABEL[v.med.stopSlot]+'から':''):'',
      v.med.slots.join('・'),JSON.stringify(v.med.doses||v.med.dose)+v.med.unit,'総量 '+(v.med.total??'不明'),
      '実績 '+v.logs.length+'件',...v.logs.map(explain)].join(' ');
    if(v.medicineId)return [v.date,SLOT_LABEL[v.slot]||'頓服',v.takenLocal?.local||v.takenAt||'時刻不明',v.dose,v.unit].join(' ');
    return JSON.stringify(v);
  }
  return alertBox({title:label,lines:['両方の控えを退避しました。この項目に残す内容を選んでください。',
    'この画面　'+explain(l),'PCファイル　'+explain(r)],buttons:[
    {label:'この画面を採用',value:'local'},{label:'PCファイルを採用',value:'remote'},
    ...(both?[{label:'両方とも服用済み',value:'both'}]:[]),{label:'保留',value:false}]});
}
async function replaceLocal(data,local,rev){
  const opts={};
  await db.importAll(data,local.revision,opts);
  await finish(opts.updated,rev);
  display(opts.updated);channel?.postMessage('changed');
}
async function synchronize(){
  const info=await files.request('data');
  const local=await db.exportAll();
  const pending=await db.pending();
  fs.token=info.token;fs.backupPending=!!info.backupPending;
  let remote=null;
  try{
    if(info.corrupt)throw Error('記録ファイルを開けません。');
    if(info.data!==null)remote=await validated(info.data);
  }catch(e){
    fs.broken=true;showFileWarning();
    await suggestRecovery(local,e);return;
  }
  const rev=info.fileRevision;
  const dirty=!!pending||fs.dirty||(fs.revision===null&&(local.medicines.length>0||local.intakes.length>0));
  const action=files.decide({fileData:remote,fileRevision:rev,local,stored:pending?pending.base:fs.revision,dirty});
  if(action==='same'){await finish(local,rev);display(local);return;}
  if(action==='import')return replaceLocal(remote,local,rev);
  fs.dirty=true;
  if(action==='merge'){
    await files.request('archive',{base:rev,data:await seal(local)});
    fs.paused=true;
    const result=await merge(pending?.prior?JSON.parse(pending.prior):null,local,remote,choose);
    const joined=await validated(result);
    const issues=reviewIssues(joined);
    checkSize(joined);
    if(issues.length&&!await confirmBox('統合後の要確認記録',issues,'確認して統合'))return;
    const next=await files.push(joined,rev);
    await replaceLocal(joined,local,next);
    toast('両方を退避し、記録を統合しました');return;
  }
  await finish(local,await files.push(local,rev));display(local);
}

const SHOW_COPIES=10;
// 控えは保存日時の新しい順に届く。読み込める控えを一覧にし、利用者が選んだものだけで復旧する。
async function suggestRecovery(local,cause){
  const {copies}=await files.request('copies');
  const found=[];
  for(const item of copies){
    if(found.length>=SHOW_COPIES)break;
    try{
      const raw=(await files.request('copy?name='+encodeURIComponent(item.name))).data;
      found.push({...item,raw,data:await validated(raw)});
    }catch{continue;}
  }
  if(!found.length)return message(Error('正常な自動控えが見つかりません。設定から手元の控えを読み込んでください。'));
  const when=c=>{const d=new Date(c.savedAt);return Number.isFinite(+d)?d.toLocaleString('ja-JP',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'日時不明';};
  const kind=c=>c.name.endsWith('_ブラウザ.json')?'退避（画面側）':c.name.endsWith('_ファイル.json')?'退避（PCファイル側）':'毎日の控え';
  for(;;){
    const pick=await alertBox({kind:'info',title:'記録ファイルを復旧しますか？',
      lines:[cause.message,'読み込める自動控えを、保存日時の新しい順に並べました。復旧に使う控えを選んでください。'],
      buttons:[...found.map((c,i)=>({label:(i===0?'【最新】':'')+when(c)+'　'+kind(c)+'　薬'+c.data.medicines.length+'件・記録'+c.data.intakes.length+'件',value:c,class:i===0?'primary':''})),
        {label:'やめる',value:false}]});
    if(!pick)return;
    const confirmed=await confirmBox('この控えで復旧しますか？',[
      '保存日時　'+when(pick)+'　'+kind(pick),'控えの名前　'+pick.name,pick.raw.sha256?'SHA-256 一致':'旧形式のため照合値なし',
      '薬 '+pick.data.medicines.length+'件・記録 '+pick.data.intakes.length+'件',
      '破損原本を退避して、この画面とPCの記録を置き換えます。未保存の変更があれば、先に設定から控えを書き出してください。',
      ...reviewIssues(pick.data)],'退避して復旧','danger');
    if(confirmed)return recover(pick.data,local);
  }
}
async function recover(data,local){
  if(!fs.token)throw Error('PCを再接続し、画面を開き直してください。');
  if((await db.exportAll()).revision!==local.revision)throw Error('記録が変更されました。再確認してください。');
  checkSize(data);
  const rev=await files.push(data,0,true);
  const info=await files.request('data');
  if(info.fileRevision!==rev||!await verify(info.data)||!files.sameRecords(await validated(info.data),data))
    throw Error('PCの復旧結果を照合できません。画面を開き直してください。');
  await replaceLocal(data,local,rev);
  toast('PCの記録を復旧し、自動保存を再開しました');
}

function failed(e){
  // 利用者が選んだ保留は接続の失敗ではない。「PCとの統合待ち」だけを表示する。
  if(e.deferred&&fs.paused)return;
  fs.ok=false;fs.error=e.message;
}
export async function save(change,revision=state.revision,restore=false){
  if(writing)throw Error('保存中です。完了後に操作してください。');
  writing=true;showFileWarning();
  try{
    await locked(async()=>{
      if(fs.broken&&restore){
        const local=await db.exportAll();
        if(local.revision!==revision)throw Error('記録が変更されました。開き直してください。');
        return recover(change,local);
      }
      // 統合の保留中も記録は端末内に残す。最初の未同期の状態（_pending）を基準に、再同期でまとめて統合する。
      if(fs.paused&&restore)throw Error('設定から先に再同期してください。');
      const options={pc:fs.mode,base:fs.revision};
      if(fs.mode&&restore&&!fs.broken){
        // 明示的な置換前に、確認画面を開いた後の別画面更新を検知する。
        const info=await files.request('rev');
        if(info.corrupt||info.fileRevision!==fs.revision)throw Error('PCの状態が変わりました。設定で再同期してから復元してください。');
      }
      if(restore)await db.importAll(change,revision,options);
      else await db.mutate(revision,change,options);
      const local=options.updated;
      display(local,options.bytes);channel?.postMessage('changed');
      if(!fs.mode)return;
      fs.dirty=true;
      if(fs.broken||fs.paused)return;
      try{
        try{
          const next=await files.push(local,options.base??0);
          if(restore){
            const info=await files.request('data');
            if(info.fileRevision!==next||!await verify(info.data)||!files.sameRecords(info.data,local))
              throw Error('PCへの復元を照合できません。');
          }
          await finish(local,next);
        }catch(e){
          if(e.status!==409)throw e;
          await synchronize();
          if(!fs.paused&&!fs.broken)await alertBox({kind:'info',title:'記録を統合しました',
            lines:['両方の控えを「自動控え」に退避しました。採用した記録をカレンダーで確認してください。']});
        }
      }catch(e){failed(e);}
      if(restore&&(fs.dirty||fs.broken||fs.paused))throw Error('端末内に読み込みましたが、PCへの復元は未確認です。上部の案内をご確認ください。');
      if(fs.paused)await alertBox({kind:'info',title:'この画面に記録しました',
        lines:['PCの記録との統合は保留中です。このまま記録を続けられます。','設定の「再同期」で、PCの記録とまとめてください。']});
    });
  }finally{writing=false;showFileWarning();}
}
export async function checkFile(force=false){
  if(!fs.mode||writing||(!force&&(fs.broken||fs.paused)))return;
  let changed=false;
  try{
    const info=await files.request('rev');
    if(writing)return;
    fs.ok=true;fs.backupPending=!!info.backupPending;
    if(force||info.corrupt||fs.dirty||info.fileRevision!==fs.revision||await db.hasPending()){
      if(writing)return;
      writing=true;
      try{await locked(synchronize);changed=true;}finally{writing=false;}
    }
    if(fs.backupPending&&!fs.broken&&!fs.paused&&!fs.dirty){
      const result=await files.request('retry',{});
      fs.backupPending=!!result.backupPending;
    }
  }catch(e){failed(e);if(force&&!e.deferred)await message(e);}
  finally{showFileWarning();}
  if(changed){
    if(force)await go('today');else if(editable())document.getElementById('sync').hidden=false;else await refresh();
  }
}
function checkZone(){
  try{
    const lines=zoneChange(localStorage);
    if(lines)alertBox({title:'端末の時間帯が変わりました',lines});
  }catch{ /* 端末の保存制限 */ }
}

function editable() {return ['qrConfirm','medEdit','settings','qrScan','ocrScan','ocrConfirm'].includes(current.name);}
async function sync() {
  if(writing) return;
  if(editable()) {
    const currentData=await db.exportAll();
    if(currentData.revision!==state.revision) document.getElementById('sync').hidden=false;
    return;
  }
  await reload();
  await refresh();
}
if(channel) channel.onmessage=()=>sync().catch(message);

// 画面の名前 → 作る関数。tab は下のボタンのどれを光らせるか。
const SCREENS = {
  today: { render: renderToday, tab: 'today' },
  calendar: { render: renderCalendar, tab: 'calendar' },
  day: { render: renderDay, tab: 'calendar' },
  meds: { render: renderMeds, tab: 'meds' },
  medEdit: { render: renderMedEdit, tab: 'meds' },
  qrScan: { render: renderQrScan, tab: 'meds' },
  qrConfirm: { render: renderQrConfirm, tab: 'meds' },
  ocrScan: { render: renderOcrScan, tab: 'meds' },
  ocrConfirm: { render: renderOcrConfirm, tab: 'meds' },
  settings: { render: renderSettings, tab: 'settings' },
};

let current = { name: 'today', params: {} };

export function currentScreen() { return current.name; }

export async function go(name, params = {}, { keepScroll = false } = {}) {
  if (document.getElementById('sync').hidden===false && name!==current.name) {
    await reload();
    document.getElementById('sync').hidden=true;
  }
  if(['qrConfirm','qrScan'].includes(current.name)&&!['qrConfirm','qrScan'].includes(name)) clearScan();
  if(['ocrConfirm','ocrScan'].includes(current.name)&&!['ocrConfirm','ocrScan'].includes(name)) clearOcr();
  current = { name, params };
  const main = document.getElementById('main');
  const y = window.scrollY;
  clear(main);
  try {
    await SCREENS[name].render(main, params);
  } catch (err) {
    showError(main, err);
  }
  for (const b of document.querySelectorAll('#tabs button')) {
    b.classList.toggle('active', b.dataset.tab === SCREENS[name].tab);
  }
  window.scrollTo(0, keepScroll ? y : 0);
  checkMissedAlert();
}

/** 今の画面を作り直す（記録を変えたあと） */
export function refresh() { return go(current.name, current.params, { keepScroll: true }); }

function showError(main, err) {
  console.error(err);
  clear(main);
  add(main, 
    h('h1', { text: 'うまく表示できませんでした' }),
    h('p', { text: 'もう一度開き直してください。直らないときは、ご家族に見てもらってください。' }),
    h('p', { class: 'muted small', text: `（くわしい内容：${err && err.message ? err.message : err}）` }),
    h('button', { type: 'button', class: 'primary wide', text: '今日の画面に戻る', onclick: () => go('today') }),
  );
}

// ---- 飲み忘れの警告（F-31, F-32, F-32a, F-38） ----
let alerting = false;

export async function checkMissedAlert() {
  if (alerting || writing || editable() || !document.getElementById('overlay').hidden) return;
  const now = new Date();
  const date = todayKey(now);
  const missed = missedToday(state.meds, state.intakes, now, state.deadlines);
  const acked = state.ack[date] || {};
  for(const s of SLOTS) if(missed[s]) missed[s]=missed[s].filter(m=>!acked[ackKey(m,s)]);
  const slots = SLOTS.filter(s=>missed[s]?.length);
  const revision=state.revision;
  if (slots.length === 0) return;

  alerting = true;
  try {
    const lines = [];
    for (const s of slots) {
      lines.push({ text: `【${SLOT_LABEL[s]}】`, strong: true });
      for (const m of missed[s]) lines.push(`未記録　${m.name}`);
    }
    await alertBox({
      kind: 'warn',
      mark: '⚠️',
      title: '飲み忘れの可能性があります',
      lines,
      note: '飲むかどうかは、医師・薬剤師に相談してください。',
    });
    if (date!==todayKey(new Date()) || revision!==state.revision) return;
    const ack={...acked};
    for (const s of slots) for(const m of missed[s]) ack[ackKey(m,s)]=true;
    await save(d=>{d.settings.ack={[date]:ack};},revision);
  } catch(e) {await message(e);}
  finally {
    alerting = false;
  }
}

// ---- 時刻の見張り：開いている間に締め時刻を過ぎたとき・日付が変わったとき ----
let lastMinuteKey = '';

async function tick() {
  const now = new Date();
  const key = `${dateKey(now)} ${now.getHours()}:${now.getMinutes()}`;
  if (key !== lastMinuteKey) {
    lastMinuteKey = key;checkZone();
    if (![...document.querySelectorAll('.correction input')].some(t=>t.value) && ['today','calendar','day'].includes(current.name) && document.getElementById('overlay').hidden && !document.activeElement?.matches('input,select,textarea') && !writing) { await refresh(); return; } // refresh の中で飲み忘れも確かめる
  }
  await checkMissedAlert();
}

async function start() {
  for (const b of document.querySelectorAll('#tabs button')) {
    b.addEventListener('click', () => go(b.dataset.tab));
  }
  await reload();
  checkZone();
  if (await files.detect()) {
    writing=true;
    try {await locked(synchronize);} catch(e){failed(e);if(!e.deferred)await message(e);}finally{writing=false;}
  }
  showFileWarning();
  state.persistent=await db.requestPersistence();
  await go('today');
  lastMinuteKey = '';
  await tick();
  setInterval(()=>tick().catch(message), 15 * 1000);
  setInterval(()=>checkFile().catch(message), 15 * 1000);
  document.querySelector('#sync button').onclick=async()=>{await reload();document.getElementById('sync').hidden=true;await go('today');};
  // ホーム画面から開き直したとき（裏から戻ったとき）にもすぐ確かめる
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      checkZone();
      try {await checkFile(); await sync();}catch(e){await message(e);return;}
      lastMinuteKey = '';
      await tick();
    }
  });

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('./sw.js').then(()=>navigator.serviceWorker.ready)
      .then(()=>{state.offline=true;}).catch(()=>{state.offline=false;});
  }
}

start().catch((err) => showError(document.getElementById('main'), err));

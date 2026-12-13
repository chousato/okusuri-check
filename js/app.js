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

export async function reload() {
  const data=await db.exportAll();
  if (data.revision<state.revision) return;
  Object.assign(state,{meds:data.medicines,intakes:data.intakes,revision:data.revision,
    deadlines:{...DEFAULT_DEADLINES,...data.settings.deadlines},ack:data.settings.ack||{}});
}

// 確認ダイアログを出す前の版を渡し、別画面が更新した古い操作を拒否する。
export async function save(change,revision=state.revision,restore=false) {
  if (writing) throw Error('保存中です。完了後に操作してください。');
  writing=true;
  try {
    if (restore) await db.importAll(change,revision);
    else await db.mutate(revision,change);
    if (files.fileState.mode && !files.fileState.broken) await saveToFile();
    channel?.postMessage('changed');
    try {await reload();} catch {throw Error('保存しましたが、表示を更新できません。再登録せず開き直してください。');}
  } finally { writing=false; }
}

// ---- パソコン：記録ファイル（filestore.js）とのやり取り ----
const CONFLICT='ほかの画面（別のブラウザ）で記録が更新されていたため、最新の記録を読み込みました。今の操作をもう一度行ってください。';

/** ファイルとブラウザの記録をそろえる。ブラウザ側を書き換えたら true。 */
async function syncWithFile() {
  const {revision:fileRevision,data:fileData}=await files.pull();
  const local=await db.exportAll();
  if (fileData!==null) {
    try { await db.prepareBackup(fileData); }
    catch (e) {
      files.fileState.broken=true;
      throw Error('記録ファイルの内容を確認できないため、読み込みと保存を止めました。お薬チェック_データの自動控えから「控えを読み込む」で戻してください。（'+e.message+'）');
    }
  }
  const step=files.decide({fileData,fileRevision,local,stored:files.fileState.revision,dirty:files.fileState.dirty});
  if (step==='same') { Object.assign(files.fileState,{revision:fileRevision,dirty:false}); return false; }
  if (step==='create' || step==='upload') {
    if (step==='create') files.fileState.revision=0;
    const r=await files.push(local);
    if (r==='conflict') { files.fileState.dirty=false; return syncWithFile(); }
    return false;
  }
  await db.importAll(fileData,local.revision);
  Object.assign(files.fileState,{revision:fileRevision,dirty:false});
  if (step==='import-lost') toast('起動ウィンドウを閉じている間の記録は、ファイルの記録で置き換えました。');
  return true;
}

async function saveToFile() {
  const r=await files.push(await db.exportAll());
  if (r==='conflict') {
    await syncWithFile();
    channel?.postMessage('changed');
    try {await reload();} catch { /* 下のメッセージで開き直しを案内 */ }
    throw Error(CONFLICT);
  }
  showFileWarning();
}

/** 15秒ごと・画面に戻ったとき：ほかのブラウザの変更や、起動ウィンドウの再開を確かめる */
async function checkFile() {
  if (!files.fileState.mode || files.fileState.broken || writing) return;
  const fileRevision=await files.peekRevision();
  if (fileRevision!==null && (files.fileState.dirty || fileRevision!==files.fileState.revision)) {
    writing=true;
    let changed;
    try { changed=await syncWithFile(); } finally { writing=false; }
    if (changed) { channel?.postMessage('changed'); await sync(); }
  }
  showFileWarning();
}

function showFileWarning() {
  const box=document.getElementById('filewarn');
  const {mode,ok,broken,dirty}=files.fileState;
  box.hidden=!mode || (ok && !broken && !dirty);
  box.textContent=broken?'記録ファイルの内容を確認できないため、ファイルへの保存を止めています。設定画面をご確認ください。'
    :'パソコンの記録ファイルに保存できていません。黒いウィンドウ（修正版を起動.cmd）を開いてください。開くと自動で保存します。';
}

function editable() {return ['qrConfirm','medEdit','settings','qrScan'].includes(current.name);}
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
    lastMinuteKey = key;
    if (![...document.querySelectorAll('.correction input')].some(t=>t.value) && ['today','calendar','day'].includes(current.name) && document.getElementById('overlay').hidden && !document.activeElement?.matches('input,select,textarea') && !writing) { await refresh(); return; } // refresh の中で飲み忘れも確かめる
  }
  await checkMissedAlert();
}

async function start() {
  for (const b of document.querySelectorAll('#tabs button')) {
    b.addEventListener('click', () => go(b.dataset.tab));
  }
  await reload();
  if (await files.detect()) {
    try { if (await syncWithFile()) await reload(); } catch (e) { await message(e); }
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

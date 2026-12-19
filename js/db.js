// 旧版のDBには接続しない。移行経路は検証済みの控えだけに限定する。
import {checkSize} from './integrity.js';
import { prepareBackup, validateSettings } from './backup.js';
export { prepareBackup };

const DB_NAME = 'okusuri-check-v2';
export const STORES = ['medicines', 'intakes', 'settings'];
const SETTING_KEYS = ['deadlines', 'ack', 'removed']; // removed：削除した薬の番号（再利用しない）
const REVISION = '_revision'; // 端末内専用。控えの世代はこの値を上書きしない。
let dbPromise;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('medicines', { keyPath: 'id' });
      const intakes = db.createObjectStore('intakes', { keyPath: 'id' });
      // null は IndexedDB のキーにならないため、頓服はこの索引に入らない。
      intakes.createIndex('regular', ['medicineId', 'date', 'slot'], { unique: true });
      db.createObjectStore('settings');
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('保存領域を更新できません。ほかの画面を閉じてから、開き直してください。'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) { db.close(); return; }
      db.onversionchange = () => { db.close(); dbPromise = undefined; };
      db.onclose = () => { dbPromise = undefined; };
      resolve(db);
    };
  }).catch((error) => { dbPromise = undefined; throw error; });
  return dbPromise;
}

// 最後の読取要求の成功イベント内で判定・書込を同期的に予約する。
// トランザクション中に IndexedDB 以外の非同期処理を待たない。
function readStores(tx, done) {
  const settings = tx.objectStore('settings');
  const requests = [
    tx.objectStore('medicines').getAll(), tx.objectStore('intakes').getAll(),
    settings.get('deadlines'), settings.get('ack'), settings.get('removed'), settings.get(REVISION),
  ];
  requests[requests.length - 1].onsuccess = () => {
    const [medicines, intakes, deadlines, ack, removed, revision = 0] = requests.map((r) => r.result);
    const data = { medicines, intakes, settings: {} };
    if (deadlines !== undefined) data.settings.deadlines = deadlines;
    if (ack !== undefined) data.settings.ack = ack;
    if (removed !== undefined) data.settings.removed = removed;
    done(data, revision);
  };
}

async function transaction(mode, run) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORES, mode);
    let result, error;
    const abort = (cause) => {
      error ??= cause;
      try { tx.abort(); } catch { /* 既に中断中でも abort イベントを待つ */ }
    };
    tx.onabort = () => reject(error ?? tx.error ?? new Error('保存が中断されました。'));
    tx.onerror = (event) => abort(event.target.error);
    tx.oncomplete = () => resolve(result);
    const guard = (fn) => (...args) => {
      try { return fn(...args); } catch (cause) { abort(cause); }
    };
    guard(() => readStores(tx, guard((data, revision) => {
      result = run(tx, data, revision, guard);
    })))();
  });
}

export function exportAll() {
  return transaction('readonly', (_, data, revision) => ({
    app: 'okusuri-check', format: 3, ...data, revision, exportedAt: new Date().toISOString(),
  }));
}

function checkRevision(actual, expected) {
  if (!Number.isSafeInteger(actual) || actual < 0 || !Number.isSafeInteger(actual + 1)) {
    throw new Error('保存した記録の世代を確認できません。');
  }
  if (actual !== expected) {
    throw new Error('ほかの画面で記録が更新されました。最新の記録を確認してから、もう一度操作してください。');
  }
}

// 画面の操作では変更した行だけを書き込む。大きな写真や過去の実績を毎回書き直さない。
function applyChanges(store, previous, rows) {
  const seen = new Set();
  for (const row of rows) {
    if (!Number.isSafeInteger(row.id) || row.id <= 0 || seen.has(row.id)) {
      throw new Error('保存するIDが不正か重複しています。');
    }
    seen.add(row.id);
    if (previous.get(row.id) !== JSON.stringify(row)) store.put(row);
  }
  for (const id of previous.keys()) if (!seen.has(id)) store.delete(id);
}

function writeSettings(tx, settings, revision) {
  const store = tx.objectStore('settings');
  for (const key of SETTING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) store.put(settings[key], key);
    else store.delete(key);
  }
  store.put(revision + 1, REVISION);
}

// 変更前の状態は未同期の最初の取引だけで保持する。途中終了後も取消と追加を判別できる。
function remember(tx,data,revision,options){
  if(!options?.pc)return;
  const store=tx.objectStore('settings');
  const req=store.getKey('_pending');
  // 同期前の変更が複数あっても最初の変更直前の状態を使う。
  const prior=JSON.stringify(data);
  req.onsuccess=()=>{
    if(req.result!==undefined)return;
    try{store.put({prior,base:options.base,revision},'_pending');}
    catch{tx.abort();}
  };
}
export async function hasPending(){
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const r=db.transaction('settings').objectStore('settings').getKey('_pending');
    r.onsuccess=()=>resolve(r.result!==undefined);
    r.onerror=()=>reject(r.error);
  });
}
export async function pending(){
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const r=db.transaction('settings').objectStore('settings').get('_pending');
    r.onsuccess=()=>resolve(r.result);
    r.onerror=()=>reject(r.error);
  });
}
export async function synced(expected){
  const db=await openDb();
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('settings','readwrite'),store=tx.objectStore('settings');
    const r=store.get(REVISION);
    let ok=false;
    r.onsuccess=()=>{if((r.result??0)===expected){store.delete('_pending');ok=true;}};
    tx.oncomplete=()=>resolve(ok);tx.onabort=()=>reject(tx.error);
  });
}
export function mutate(expectedRevision, callback, options) {
  return transaction('readwrite', (tx, data, revision) => {
    checkRevision(revision, expectedRevision);
    remember(tx,data,revision,options);
    const snapshot = (rows) => new Map(rows.map((r) => [r.id, JSON.stringify(r)]));
    const medicines = snapshot(data.medicines);
    const intakes = snapshot(data.intakes);
    const result = callback(data);
    if (typeof result?.then === 'function') {
      Promise.resolve(result).catch(() => {});
      throw new Error('保存中は非同期処理を実行できません。');
    }
    validateSettings(data.settings);
    const updated={app:'okusuri-check',format:3,...data,revision:revision+1,exportedAt:new Date().toISOString()};
    const size=checkSize(updated);
    if(options)options.bytes=size;
    if(options)options.updated=updated;
    applyChanges(tx.objectStore('medicines'), medicines, data.medicines);
    applyChanges(tx.objectStore('intakes'), intakes, data.intakes);
    writeSettings(tx, data.settings, revision);
    return revision + 1;
  });
}

// 事前検証・画像復号がすべて終わった時点で世代を再確認する。
// 置換後の全行（写真、日別実績、設定を含む）も同じ取引内で照合してから確定する。
export async function importAll(input, expectedRevision, options) {
  const ready = await prepareBackup(input);
  checkSize(ready);
  return transaction('readwrite', (tx, data, revision, guard) => {
    checkRevision(revision, expectedRevision);
    remember(tx,data,revision,options);
    if(options)options.updated={app:'okusuri-check',format:3,medicines:ready.medicines,intakes:ready.intakes,settings:ready.settings,revision:revision+1,exportedAt:new Date().toISOString()};
    for (const name of STORES) tx.objectStore(name).clear();
    for (const name of ['medicines', 'intakes']) {
      const store = tx.objectStore(name);
      for (const row of ready[name]) store.add(row);
    }
    writeSettings(tx, ready.settings, revision);
    readStores(tx, guard((actual, savedRevision) => {
      const matches = (key) => JSON.stringify(actual[key]) === JSON.stringify(ready[key]);
      if (savedRevision !== revision + 1 || !matches('medicines') || !matches('intakes') ||
          !SETTING_KEYS.every((key) =>
            JSON.stringify(actual.settings[key]) === JSON.stringify(ready.settings[key]))) {
        throw new Error('復元した記録の照合に失敗したため、置き換えを中断しました。');
      }
    }));
    return revision + 1;
  });
}

export async function requestPersistence() {
  try {
    if (await navigator.storage?.persisted?.()) return true;
    return !!(await navigator.storage?.persist?.());
  } catch { return false; }
}

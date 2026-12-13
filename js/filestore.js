// パソコン用：起動ウィンドウ（start.py）を通して、記録をファイルにも保存する。
// スマホ・タブレット（GitHub Pages など）には窓口（api）が無いので、何もしない。
// 競合時には退避・統合：開いたとき・15秒ごとにファイルの世代を確かめ、変わっていれば読み直す。
// 世代と「未保存あり」は localStorage に置き、同じブラウザの別タブ・再起動後も引き継ぐ。

const KEY = { mode: 'okusuri-v2-file-mode', rev: 'okusuri-v2-file-rev', dirty: 'okusuri-v2-file-dirty' };
const HEADERS = { 'X-Okusuri': '1' };
const memory = {};

function read(key) {
  try { return localStorage.getItem(key); } catch { return memory[key] ?? null; }
}
function write(key, value) {
  memory[key] = value;
  try {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  } catch { /* 保存できなくても動作は続ける */ }
}

export const fileState = {
  backupPending:false, paused:false, token:null,
  mode: false,     // このパソコンでファイル保存を使っている
  ok: false,       // いまファイルに届いている
  broken: false,   // ファイルの内容を確認できない（上書きしない）
  path: '',        // 記録ファイルの場所（設定画面に表示）
  get revision() { const raw = read(KEY.rev); const v = raw === null ? NaN : Number(raw); return Number.isSafeInteger(v) && v >= 0 ? v : null; },
  set revision(v) { write(KEY.rev, v === null ? null : String(v)); },
  get dirty() { return read(KEY.dirty) === '1'; },
  set dirty(v) { write(KEY.dirty, v ? '1' : null); },
};

import {seal} from './integrity.js';
export async function request(path,payload){
  const writing=payload!==undefined;
  const response=await fetch('api/'+path,{cache:'no-store',headers:writing?{...HEADERS,'Content-Type':'application/json'}:HEADERS,
    ...(writing?{method:'PUT',body:JSON.stringify(payload)}:{})});
  if(!response.headers.get('content-type')?.includes('json'))throw Error('起動ウィンドウを確認してください。');
  const result=await response.json();
  if(result.corrupt){
    Object.assign(fileState,{ok:true,broken:true,token:result.token,path:result.path});
    return result;
  }
  if(!response.ok){
    const e=Error(response.status===409?'別の画面で更新されました。再同期してください。':
      response.status===413?'64MBの上限を超えています。':'保存先の空き容量と書き込み権限を確認してください。');
    e.status=response.status;throw e;
  }
  return result;
}
export async function detect(){
  try{
    const info=await request('rev');
    if(!info.corrupt&&!Number.isSafeInteger(info.fileRevision))throw Error();
    Object.assign(fileState,{mode:true,ok:true,path:info.path,backupPending:!!info.backupPending});
    write(KEY.mode,'1');return true;
  }catch{
    fileState.mode=read(KEY.mode)==='1'||location.hostname==='127.0.0.1'&&location.port==='8124';
    fileState.ok=false;return false;
  }
}
export async function push(data,base,recover=false){
  const signed=await seal(data);
  const info=await request(recover?'recover':'data',recover?{token:fileState.token,data:signed}:{base,data:signed});
  if(info.corrupt||!Number.isSafeInteger(info.fileRevision))throw Error('記録ファイルを確認してください。');
  fileState.backupPending=!!info.backupPending;
  return info.fileRevision;
}
export function sameRecords(a,b){
  const pick=d=>JSON.stringify([d.medicines,d.intakes,d.settings?.deadlines??null,d.settings?.ack??null,d.settings?.removed??null]);
  return pick(a)===pick(b);
}
export function decide({fileData,fileRevision,local,stored,dirty}){
  if(fileData===null)return 'create';
  if(sameRecords(fileData,local))return 'same';
  if(dirty&&stored===fileRevision)return 'upload';
  return dirty?'merge':'import';
}

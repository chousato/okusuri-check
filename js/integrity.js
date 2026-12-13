// 64 MiB は照合値等を含む実ファイルの大きさ。世代番号の桁数も確保する。
export const MAX_BYTES=64*1024*1024;
const encoder=new TextEncoder();
export function bytes(value){return encoder.encode(JSON.stringify(value)).length;}
export function sizeOf(data){
  return bytes({...data,integrity:'SHA-256',sha256:'0'.repeat(64),fileRevision:Number.MAX_SAFE_INTEGER});
}
export function checkSize(data){
  const size=sizeOf(data);
  if(size>MAX_BYTES)throw Error('64MBを超えるため保存できません。写真の容量を減らしてください。');
  return size;
}
export async function seal(input){
  const {sha256,fileRevision,...data}=input;
  data.integrity='SHA-256';
  const digest=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(data)));
  return {...data,sha256:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')};
}
export async function verify(input){
  if(!input || typeof input!=='object')throw Error('控えの形式を確認してください。');
  if(input.integrity!==undefined&&input.integrity!=='SHA-256')throw Error('照合方式を確認してください。');
  if(!Object.prototype.hasOwnProperty.call(input,'sha256')&&input.integrity===undefined)return false;
  if(typeof input.sha256!=='string'||input.sha256!==(await seal(input)).sha256)
    throw Error('SHA-256が一致しません。別の控えを選んでください。');
  return true;
}
export function zoneChange(storage,zone=Intl.DateTimeFormat().resolvedOptions().timeZone,offset=-new Date().getTimezoneOffset()){
  const key='okusuri-v203-zone', next=zone+' (UTC'+(offset>=0?'+':'')+offset/60+')';
  const before=storage.getItem(key);
  storage.setItem(key,next);
  return before&&before!==next ? [before+' → '+next,'記録済みの現地日時は保持されます。新しい予定の日付と時間帯を確認してください。'] : null;
}

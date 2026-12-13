// パソコン用：起動ウィンドウ（start.py）を通して、記録をファイルにも保存する。
// スマホ・タブレット（GitHub Pages など）には窓口（api）が無いので、何もしない。
// ファイルが「正」：開いたとき・15秒ごとにファイルの世代を確かめ、変わっていれば読み直す。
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
  mode: false,     // このパソコンでファイル保存を使っている
  ok: false,       // いまファイルに届いている
  broken: false,   // ファイルの内容を確認できない（上書きしない）
  path: '',        // 記録ファイルの場所（設定画面に表示）
  get revision() { const raw = read(KEY.rev); const v = raw === null ? NaN : Number(raw); return Number.isSafeInteger(v) && v >= 0 ? v : null; },
  set revision(v) { write(KEY.rev, v === null ? null : String(v)); },
  get dirty() { return read(KEY.dirty) === '1'; },
  set dirty(v) { write(KEY.dirty, v ? '1' : null); },
};

async function getJson(path) {
  const r = await fetch('api/' + path, { cache: 'no-store', headers: HEADERS });
  if (r.status === 404 && !r.headers.get('content-type')?.includes('json')) return null; // 窓口が無い
  if (!r.ok) throw Error('記録ファイルを読み取れません。');
  return r.json();
}

/** 起動時：窓口があるか確かめる。前にファイル保存を使っていたのに届かないときは ok=false。 */
export async function detect() {
  try {
    const info = await getJson('rev');
    if (info) {
      Object.assign(fileState, { mode: true, ok: true, path: info.path });
      write(KEY.mode, '1');
      return true;
    }
  } catch { /* 起動ウィンドウが閉じている */ }
  fileState.mode = read(KEY.mode) === '1';
  fileState.ok = false;
  return false;
}

/** ファイルの世代だけを尋ねる（軽い）。届かなければ null。 */
export async function peekRevision() {
  try {
    const info = await getJson('rev');
    fileState.ok = !!info;
    return info ? info.fileRevision : null;
  } catch {
    fileState.ok = false;
    return null;
  }
}

/** ファイルの記録を読む。{ revision, data|null } */
export async function pull() {
  const info = await getJson('data');
  if (!info) throw Error('記録ファイルの窓口が見つかりません。');
  fileState.ok = true;
  return { revision: info.fileRevision, data: info.data };
}

/** ファイルへ書く。'saved' | 'conflict'（ほかの画面が先に書いた）| 'offline' | 'failed' */
export async function push(data) {
  const body = JSON.stringify({ base: fileState.revision ?? 0, data });
  let r;
  try {
    r = await fetch('api/data', {
      method: 'PUT', cache: 'no-store', body,
      headers: { ...HEADERS, 'Content-Type': 'application/json' },
    });
  } catch {
    Object.assign(fileState, { ok: false, dirty: true });
    return 'offline';
  }
  if (r.status === 409) { fileState.ok = true; return 'conflict'; }
  if (!r.ok) {
    Object.assign(fileState, { ok: false, dirty: true });
    return 'failed';
  }
  const { fileRevision } = await r.json();
  Object.assign(fileState, { ok: true, dirty: false, revision: fileRevision });
  return 'saved';
}

/** ファイルとブラウザの記録が同じか（世代・書き出し日時は比べない） */
export function sameRecords(a, b) {
  const pick = (d) => JSON.stringify([d.medicines, d.intakes, d.settings?.deadlines ?? null, d.settings?.ack ?? null]);
  return pick(a) === pick(b);
}

/**
 * 起動時・復帰時にファイルとブラウザをそろえる手順を決める（画面や保存処理から独立させて試験する）。
 * stored：このブラウザが最後にそろえたファイルの世代、dirty：ファイルに書けなかった変更があるか
 */
export function decide({ fileData, fileRevision, local, stored, dirty }) {
  if (fileData === null) return 'create';                 // ファイルがまだ無い：今の記録で作る
  if (sameRecords(fileData, local)) return 'same';
  if (dirty && stored === fileRevision) return 'upload';   // 閉じている間の変更を書く（ファイルは変わっていない）
  return dirty ? 'import-lost' : 'import';                 // ファイルが正。dirty なら閉じている間の変更は失われる
}

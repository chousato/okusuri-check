// 写真の文字読み取り（端末の中だけで行う。写真も文字も外部には送らない）
// 部品（tesseract.js）と日本語の辞書はアプリと同じ場所に置き、必要になったときだけ読み込む。
import { checkImage } from './photo.js';

const MAX_SIDE = 2400;
let libraryPromise = null;
let workerPromise = null;
let report = null; // 読み取り中の進み具合の知らせ先

const url = (path) => new URL(path, document.baseURI).href;

function loadLibrary() {
  if (!libraryPromise) {
    libraryPromise = new Promise((resolve, reject) => {
      if (globalThis.Tesseract) { resolve(globalThis.Tesseract); return; }
      const s = document.createElement('script');
      s.src = 'lib/tesseract/tesseract.min.js';
      s.onload = () => (globalThis.Tesseract ? resolve(globalThis.Tesseract) : reject(new Error('文字の読み取り部品を読み込めませんでした')));
      s.onerror = () => { libraryPromise = null; reject(new Error('文字の読み取り部品を読み込めませんでした')); };
      document.head.append(s);
    });
  }
  return libraryPromise;
}

// SIMD（高速な計算）に対応した端末では速い版を使う。判定の中身は wasm-feature-detect と同じ。
function simdSupported() {
  try {
    return WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0,1,5,1,96,0,1,123,3,2,1,0,10,10,1,8,0,65,0,253,15,253,98,11]));
  } catch { return false; }
}

// 準備（部品の読み込みと辞書の展開）が全体の約3割、文字の読み取りが残り7割として知らせる。
const STEPS = { 'loading tesseract core': [0, 10], 'initializing tesseract': [10, 15],
  'loading language traineddata': [15, 25], 'initializing api': [25, 30], 'recognizing text': [30, 100] };
function logger(m) {
  const step = STEPS[m.status];
  if (!step || !report) return;
  const p = Math.max(0, Math.min(1, Number(m.progress) || 0));
  report(Math.round(step[0] + (step[1] - step[0]) * p));
}

function getWorker() {
  if (!workerPromise) {
    workerPromise = loadLibrary().then((T) => T.createWorker('jpn', 1 /* OEM.LSTM_ONLY */, {
      workerPath: url('lib/tesseract/worker.min.js'),
      corePath: url(simdSupported() ? 'lib/tesseract/core/tesseract-core-simd-lstm.wasm.js' : 'lib/tesseract/core/tesseract-core-lstm.wasm.js'),
      langPath: url('lib/tesseract/lang'),
      workerBlobURL: false,
      gzip: true,
      cacheMethod: 'none', // 辞書はアプリの保存領域（sw.js）にあるので二重に保存しない
      logger,
      errorHandler: () => {},
    })).then(async (w) => {
      await w.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
      return w;
    });
    workerPromise.catch(() => { workerPromise = null; });
  }
  return workerPromise;
}

/** 読み取り部品を止めてメモリを空ける（画面を離れたとき・「やめる」を押したとき） */
export async function stopOcr() {
  const p = workerPromise;
  workerPromise = null;
  report = null;
  if (!p) return;
  try { await (await p).terminate(); } catch { /* 起動前に止めた場合 */ }
}

/** 写真を縮小・白黒にして、文字を読みやすくする。写真そのものは保存しない。 */
async function prepare(file) {
  await checkImage(file);
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < px.length; i += 4) {
      const y = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000 | 0;
      px[i] = y;
      hist[y]++;
    }
    // 暗い方・明るい方の1%を除いた範囲を、黒から白までに広げる
    const total = w * h, cut = total * 0.01;
    let lo = 0, hi = 255, n = 0;
    while (lo < 255 && (n += hist[lo]) < cut) lo++;
    n = 0;
    while (hi > 0 && (n += hist[hi]) < cut) hi--;
    if (hi - lo < 32) { lo = 0; hi = 255; }
    const k = 255 / (hi - lo);
    for (let i = 0; i < px.length; i += 4) {
      const y = Math.max(0, Math.min(255, (px[i] - lo) * k));
      px[i] = px[i + 1] = px[i + 2] = y;
      px[i + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(src);
  }
}

function aborted() {
  const e = new Error('読み取りをやめました。');
  e.name = 'AbortError';
  return e;
}

/**
 * 写真の文字を行ごとに読む。
 * @returns {Promise<{lines: {text: string, confidence: number}[]}>}
 */
export async function readText(file, { onProgress, signal } = {}) {
  if (signal?.aborted) throw aborted();
  const canvas = await prepare(file);
  let onAbort;
  try {
    if (signal?.aborted) throw aborted();
    report = onProgress || null;
    report?.(0);
    const stop = new Promise((_, reject) => {
      onAbort = () => { stopOcr(); reject(aborted()); };
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    const worker = await Promise.race([getWorker(), stop]);
    const result = await Promise.race([worker.recognize(canvas, {}, { text: false, blocks: true }), stop]);
    report?.(100);
    const lines = [];
    for (const b of result.data.blocks || []) {
      for (const p of b.paragraphs || []) {
        for (const l of p.lines || []) {
          const text = String(l.text || '').trim();
          if (text) lines.push({ text, confidence: Math.round(Number(l.confidence) || 0) });
        }
      }
    }
    return { lines };
  } finally {
    report = null;
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    canvas.width = canvas.height = 0; // 写真の中身をすぐに手放す
  }
}

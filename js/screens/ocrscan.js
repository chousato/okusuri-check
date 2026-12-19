// 明細の写真から登録：撮影 → 文字の読み取り（端末の中だけ）→ 確認画面 → 登録
// QRコードのない薬剤情報提供書やお薬手帳シールに使う。読み取った内容は必ず人が確認する。
import { add, h } from '../ui.js';
import { go, currentScreen } from '../app.js';
import { todayKey } from '../rules.js';
import { readText, stopOcr } from '../ocr.js';
import { parseReceipt, toOcrCandidates } from '../receipt.js';
import { renderConfirm } from './qrscan.js';

const NOTHING = '読み取れませんでした。明るい場所で、紙を平らにして撮り直すか、手で入力してください。';
let candidates = null;   // 読み取った候補（写真そのものは持たない）
let job = null;          // 読み取り中の { controller }
let lastMessage = null;

/** 画面を離れたとき：読み取りを止め、結果と部品のメモリを手放す */
export function clearOcr() {
  job?.controller.abort();
  job = null;
  candidates = null;
  lastMessage = null;
  stopOcr();
}

export function renderOcrScan(main, params = {}) {
  if (params.reset) { job?.controller.abort(); job = null; candidates = null; lastMessage = null; }
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const gallery = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const status = h('div', { role: 'status' });
  const buttons = [
    h('button', { type: 'button', class: 'primary wide', text: '📷 明細を撮影する', onclick: () => camera.click() }),
    h('button', { type: 'button', class: 'wide', text: '🖼️ 撮ってある写真から選ぶ', onclick: () => gallery.click() }),
  ];
  for (const input of [camera, gallery]) {
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      input.value = '';
      if (f) read(f, status, buttons);
    });
  }
  add(main,
    h('h1', { text: '明細の写真から登録' }),
    h('div', { class: 'notice' },
      h('p', { text: '薬局でもらった明細（薬の説明書やお薬手帳のシール）の、薬の名前と飲み方が書かれた所を撮影してください。' }),
      h('p', { class: 'small', text: '明るい場所で、紙を平らにして、文字が大きくはっきり写るように撮ってください。読み取りはこの端末の中だけで行い、写真は保存も送信もしません。' }),
      h('p', { class: 'small', text: '読み取りは間違えることがあります。登録の前に、必ず明細と見比べてください。初めて使うときは準備に時間がかかります。' })),
    buttons, camera, gallery, status);
  drawStatus(status, buttons);
}

function drawStatus(status, buttons) {
  buttons.forEach(b => { b.disabled = !!job; });
  status.replaceChildren(...[
    lastMessage ? h('div', { class: `notice ${lastMessage.kind === 'warn' ? 'red' : ''}` }, h('p', { text: lastMessage.text })) : null,
    candidates?.length ? h('p', { text: `読み取った薬：${candidates.length}件` }) : null,
    candidates?.length ? h('button', { type: 'button', class: 'primary wide', text: '読み取った内容を確認する', onclick: () => go('ocrConfirm') }) : null,
    lastMessage?.kind === 'warn' ? h('button', { type: 'button', class: 'wide', text: '✏️ 手で入力して登録', onclick: () => go('medEdit') }) : null,
    h('button', { type: 'button', class: 'wide', text: 'やめて戻る', onclick: () => go('meds') }),
  ].filter(Boolean));
}

async function read(file, status, buttons) {
  if (job) return;
  const controller = new AbortController();
  const mine = job = { controller };
  candidates = null;
  lastMessage = null;
  buttons.forEach(b => { b.disabled = true; });
  const text = h('p', { text: '読み取っています… 0%' });
  const bar = h('progress', { class: 'ocr', max: '100', value: '0' });
  status.replaceChildren(h('div', { class: 'notice' }, text, bar),
    h('button', { type: 'button', class: 'wide', text: 'やめる', onclick: () => controller.abort() }));
  const started = performance.now();
  try {
    const { lines } = await readText(file, {
      signal: controller.signal,
      onProgress: (n) => { if (job === mine) { text.textContent = `読み取っています… ${n}%`; bar.value = n; } },
    });
    if (job !== mine) return;
    const today = todayKey(new Date());
    candidates = toOcrCandidates(parseReceipt(lines, today), today);
    console.info('OCR', Math.round(performance.now() - started), 'ms', lines.length, 'lines');
    lastMessage = candidates.length
      ? { kind: 'ok', text: '読み取りました。次の画面で、明細と見比べて確認してください。' }
      : { kind: 'warn', text: NOTHING };
  } catch (e) {
    if (job !== mine) return;
    lastMessage = e.name === 'AbortError'
      ? { kind: 'ok', text: '読み取りをやめました。' }
      : { kind: 'warn', text: (e.message || '写真を読み取れませんでした。') + ' ' + NOTHING };
  } finally {
    if (job === mine) job = null;
  }
  if (currentScreen() === 'ocrScan' && status.isConnected) drawStatus(status, buttons);
}

export function renderOcrConfirm(main) {
  if (!candidates?.length) {
    add(main, h('p', { class: 'notice red', text: NOTHING }),
      h('button', { type: 'button', class: 'wide', text: '撮り直す', onclick: () => go('ocrScan', { reset: true }) }));
    return;
  }
  add(main, h('p', { class: 'notice red', text: '写真から読み取った内容です。薬の名前・量・飲み方・日数を、必ず明細と見比べてください。正しい薬だけに印を付けてください。' }));
  renderConfirm(main, {
    candidates, screen: 'ocrConfirm', ocr: true,
    back: { text: '写真の読み取りに戻る', onclick: () => go('ocrScan') },
    done: clearOcr,
  });
}

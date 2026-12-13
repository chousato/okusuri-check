// QR コードの読み取り（端末の中だけで行う。外部には送らない）
import { decodeShiftJIS, isJahisText, splitInfo, joinSplitTexts, checkPatients, parseJahis, JahisError, MAX_QR_TEXT } from './jahis.js';
import { checkImage } from './photo.js';

let readerPromise;

/** 読み取り部品（zxing-wasm）を必要になったときだけ読み込む */
export function loadReader() {
  if (!readerPromise) {
    readerPromise = new Promise((resolve, reject) => {
      const done = () => {
        const Z = globalThis.ZXingWASM;
        if (!Z) { reject(new Error('読み取り部品を読み込めませんでした')); return; }
        Z.prepareZXingModule({
          overrides: {
            // 部品本体（.wasm）もアプリと同じ場所から読む（圏外でも使えるように）
            locateFile: (path, prefix) => (path.endsWith('.wasm')
              ? new URL(`lib/zxing/${path}`, document.baseURI).href
              : prefix + path),
          },
        });
        resolve(Z);
      };
      if (globalThis.ZXingWASM) { done(); return; }
      const s = document.createElement('script');
      s.src = 'lib/zxing/zxing-reader.js';
      s.onload = done;
      s.onerror = () => { readerPromise = null; reject(new Error('読み取り部品を読み込めませんでした')); };
      document.head.append(s);
    });
  }
  return readerPromise;
}

/** 写真の中の QR コードを全部読む */
export async function readQrFromImage(file) {
  await checkImage(file);
  const Z = await loadReader();
  const results = await Z.readBarcodes(file, { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 16 });
  return results
    .filter((r) => r.isValid)
    .map((r) => ({ bytes: r.bytes, seqSize: r.sequenceSize, seqIndex: r.sequenceIndex, seqId: r.sequenceId }));
}

/**
 * 何枚かに分かれた QR を集めて、そろったものからお薬手帳データにする。
 * 分かれ方は2種類ある（設計書 6.5）：
 *  1) QR の「連結機能」：記号ごとの生データをつないでから文字にする
 *  2) JAHIS の 911 分割制御：文字にしたデータを行の区切りでつなぐ
 */
export class QrCollector {
  constructor() {
    this.symbols = new Map();
    this.splits = new Map();
    this.complete = [];
    this.notJahis = 0;
  }

  /** @returns {'complete'|'partial'|'duplicate'|'not-jahis'} */
  addSymbol({ bytes, seqSize, seqIndex, seqId }) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_QR_TEXT)
      throw new JahisError('size', 'QRのデータ量を確認できません。');
    // ZXing は通常の非連結 QR に対して -1, -1, "" を返す。
    if (seqSize == null || seqSize === -1 || seqSize === 0) {
      if ((seqIndex != null && seqIndex !== -1) || (seqId != null && seqId !== '')) conflict();
      return this.addText(decodeShiftJIS(bytes));
    }
    if (!Number.isInteger(seqSize) || seqSize < 2 || seqSize > 16 ||
        !Number.isInteger(seqIndex) || seqIndex < 0 || seqIndex >= seqSize ||
        !/^\d{1,3}$/.test(seqId) || Number(seqId) > 255) conflict();
    return this.addPart(this.symbols, String(Number(seqId)), seqSize, seqIndex, new Uint8Array(bytes), parts => {
      const all = new Uint8Array(parts.reduce((n,b) => n + b.length, 0));
      let offset = 0;
      for (const b of parts) { all.set(b, offset); offset += b.length; }
      return this.addText(decodeShiftJIS(all));
    });
  }

  addText(text) {
    if (!isJahisText(text)) { this.notJahis++; return 'not-jahis'; }
    const info = splitInfo(text);
    if (!info) return this.addComplete(text);
    return this.addPart(this.splits, info.id, info.total, info.index - 1, text,
      parts => this.addComplete(joinSplitTexts(parts)));
  }

  // どちらの方式も内部では0始まり。完成した組も保持し、再撮影による未完への逆戻りを防ぐ。
  addPart(groups, id, total, index, data, finish) {
    const g = groups.get(id) || { total, parts: new Map(), done: false };
    if (g.total !== total) conflict();
    if (g.parts.has(index)) {
      const old = g.parts.get(index);
      if (data === old || (data instanceof Uint8Array && old.length === data.length && old.every((v,i) => v === data[i])))
        return 'duplicate';
      conflict();
    }
    let used = data.length;
    for (const group of [...this.symbols.values(), ...this.splits.values()]) {
      for (const part of group.parts.values()) used += part.length;
    }
    if (used > MAX_QR_TEXT || (!groups.has(id) && groups.size >= 64)) tooLarge();
    if (g.parts.size + 1 !== total) {
      g.parts.set(index, data);
      groups.set(id, g);
      return 'partial';
    }
    const ordered = Array.from({ length: total }, (_, i) => i === index ? data : g.parts.get(i));
    if (ordered.some(v => v == null)) conflict();
    // 復号・患者照合・構文検査まで成功してから完成済みにする。
    const result = finish(ordered);
    g.parts.set(index, data);
    g.done = true;
    g.waitingForSplit = result === 'partial';
    groups.set(id, g);
    return result;
  }

  addComplete(text) {
    if (this.complete.includes(text)) return 'duplicate';
    if (this.complete.length >= 64 || this.complete.reduce((n,s) => n+s.length, text.length) > MAX_QR_TEXT) tooLarge();
    parseJahis(text);
    checkPatients([...this.complete, text]);
    this.complete.push(text);
    return 'complete';
  }

  pending() {
    return [...this.symbols.values(), ...this.splits.values()].filter(g => !g.done)
      .map(g => ({ have: g.parts.size, total: g.total }));
  }

  clearPending() {
    for (const [id, g] of this.symbols) if (!g.done || g.waitingForSplit) this.symbols.delete(id);
    for (const [id, g] of this.splits) if (!g.done) this.splits.delete(id);
  }
}

function conflict() {
  throw new JahisError('split', '分割QRの番号または内容が一致しません。同じ組を撮り直してください。');
}
function tooLarge() {
  throw new JahisError('size', '一度に読み取れる量を超えています。調剤ごとに撮影してください。');
}

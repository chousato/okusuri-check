// 控えは信頼できない入力。DBを開く前に構造、参照、予定、写真を全件検査する。
import { SLOTS, validDate, units, makePlan, doseAt } from './plan.js';
import { todayKey } from './rules.js';

const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.getPrototypeOf(value) === Object.prototype;
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;
const nonempty = (v) => typeof v === 'string' && !!v.trim();
const positive = (v) => Number.isFinite(v) && v > 0;
const day = (v) => typeof v === 'string' && validDate(v);
const slot = (v) => SLOTS.includes(v);
function check(ok, location, message = '値が不正です。') {
  if (!ok) throw new Error(location + '：' + message);
}

function timestamp(value, at) {
  // Date.parseだけでは 2/30 等が別の日として通ってしまう。
  check(typeof value === 'string' && day(value.slice(0, 10))
    && /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.test(value)
    && Number.isFinite(Date.parse(value)), at, '日付・時刻と時差を確認してください。');
  return new Date(value).toISOString();
}

function amount(value, at, isDose = true) {
  check(positive(value) && (!isDose || value < 1e6), at);
  try { return units(value); } catch (e) { throw new Error(at + '：' + e.message); }
}

export function validateSettings(settings, old = false) {
  check(object(settings) && Object.keys(settings).every(k => ['deadlines', 'ack'].includes(k)), '設定');
  if ('deadlines' in settings) {
    const d = settings.deadlines;
    check(object(d) && Object.keys(d).length === SLOTS.length, '設定・締め時刻');
    let previous = '';
    for (const key of SLOTS) {
      const t = d[key];
      check(typeof t === 'string' && /^(?:(?:0[5-9]|1\d|2[0-3]):(?:00|30)|24:00)$/.test(t)
        && t > previous, '設定・締め時刻 ' + key, '05:00～24:00の30分刻みで、朝から順に設定してください。');
      previous = t;
    }
  }
  if ('ack' in settings) {
    check(object(settings.ack), '設定・確認済みの印');
    for (const [date, marks] of Object.entries(settings.ack)) {
      check(day(date) && object(marks), '設定・確認日');
      for (const [key, mark] of Object.entries(marks)) {
        // 旧版の時間帯単位の印はそのまま保管する。新しい薬別の警告には適用しない。
        const [id, time, version, ...rest] = key.split('-');
        const current = !old && !rest.length && slot(time)
          && [id, version].every(v => /^[1-9]\d*$/.test(v) && positiveId(Number(v)));
        check(mark === true && (slot(key) || current), '設定・確認済みの印 ' + date);
      }
    }
  }
}

// 写真はアプリが作る長辺800px以下のJPEGだけ。復号前にヘッダーの寸法を検査する。
const JPEG_PREFIX = 'data:image/jpeg;base64,';
export function isPhotoUrl(value) {
  if (typeof value !== 'string' || !value.startsWith(JPEG_PREFIX) || value.length > 2 * 1024 * 1024) return false;
  const encoded = value.slice(JPEG_PREFIX.length);
  if (!encoded || encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded)) return false;
  let bytes;
  try { bytes = atob(encoded); } catch { return false; }
  const word = (i) => bytes.charCodeAt(i) * 256 + bytes.charCodeAt(i + 1);
  if (word(0) !== 0xffd8 || word(bytes.length - 2) !== 0xffd9) return false;
  let frame = false;
  for (let i = 2; i < bytes.length - 4;) {
    if (bytes.charCodeAt(i++) !== 0xff) return false;
    while (bytes.charCodeAt(i) === 0xff) i++;
    const marker = bytes.charCodeAt(i++);
    const length = word(i);
    if (!(length >= 2 && i + length <= bytes.length - 2)) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) {
      if (frame || length < 11 || ![word(i + 3), word(i + 5)].every(n => n >= 1 && n <= 800)) return false;
      frame = true;
    } else if (marker === 0xda) {
      return frame && length >= 8 && i + length < bytes.length - 2;
    } else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xcc].includes(marker)) return false;
    i += length;
  }
  return false;
}

async function decodePhoto(url, at) {
  check(isPhotoUrl(url), at, '長辺800px以下のJPEG写真を確認してください。');
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    check([image.naturalWidth, image.naturalHeight].every(n => n > 0 && n <= 800), at);
  } catch { throw new Error(at + '：写真を読み込めません。'); }
}

function validateMedicine(m, at) {
  check(object(m) && positiveId(m.id) && positiveId(m.version), at + ' ID・予定版');
  check(nonempty(m.name), at + ' 薬名');
  check(m.kind === 'regular' || m.kind === 'prn', at + ' 種別');
  const regular = m.kind === 'regular';
  check(Array.isArray(m.slots) && m.slots.every(slot) && new Set(m.slots).size === m.slots.length
    && regular === (m.slots.length > 0), at + ' 時間帯');
  check(day(m.startDate), at + ' 開始日');
  for (const key of ['effectiveFrom', 'stopDate', 'commonDate', 'dispensedDate']) {
    if (m[key] != null) check(day(m[key]), at + ' ' + key);
  }
  for (const key of ['startSlot', 'commonSlot']) {
    if (m[key] != null) check(slot(m[key]), at + ' ' + key);
  }
  for (const key of ['createdAt', 'updatedAt']) {
    if (m[key] != null) m[key] = timestamp(m[key], at + ' ' + key);
  }
  for (const key of ['name', 'unit', 'note', 'source', 'pharmacy', 'quantity', 'quantityUnit', 'rpNo', 'batchId']) {
    if (m[key] != null) check(typeof m[key] === 'string', at + ' ' + key);
  }
  for (const key of ['individual', 'legacy']) {
    if (key in m) check(typeof m[key] === 'boolean', at + ' ' + key);
  }
  if (m.maxPerDay != null) check(!regular && positiveId(m.maxPerDay), at + ' 1日上限');
  if (m.minIntervalHours != null) check(!regular && positive(m.minIntervalHours)
    && Number.isFinite(m.minIntervalHours * 3600000), at + ' 間隔');
  if (m.legacy) {
    // 旧版には量の精度制限がなく、当時の用量・期間の空欄を補えない。
    check(m.dose == null || positive(m.dose), at + ' 1回量');
    check(m.days == null && m.total == null && m.doses == null, at + ' 旧版の処方量');
    return;
  }
  check(nonempty(m.unit), at + ' 単位');
  if (m.doses != null) {
    check(regular && object(m.doses) && Object.keys(m.doses).length === m.slots.length, at + ' 各回量');
    for (const key of m.slots) amount(m.doses[key], at + ' 各回量 ' + key);
  }
  if (!m.doses || m.dose != null) amount(m.dose, at + ' 1回量');
  if (m.total != null) amount(m.total, at + ' 総量', false);
  if (regular) {
    try { makePlan(m); } catch (e) { throw new Error(at + '：' + e.message); }
  } else {
    check(m.days == null, at + ' 頓服の日数');
    if (m.total != null) check(units(m.total) % units(m.dose) === 0, at + ' 頓服の総量');
  }
}

function validateIntake(i, at, old, versions, seen) {
  check(object(i) && positiveId(i.id), at + ' ID');
  const meds = versions.get(i.medicineId);
  check(!!meds, at + ' 薬ID', '対応する薬がありません。');
  check(day(i.date), at + ' 記録日');
  check(i.slot === null || slot(i.slot), at + ' 時間帯');
  if (i.slot !== null) {
    const key = [i.medicineId, i.date, i.slot].join('/');
    check(!seen.has(key), at, '同じ薬・日・時間帯の記録が重複しています。控えを残して内容を確認してください。');
    seen.add(key);
  }
  if (old) {
    i.legacy = true;
    i.version = null;
    i.dose = null;
    i.recordedAt = timestamp(i.takenAt, at + ' 旧記録日時');
    if (i.slot !== null && todayKey(new Date(i.recordedAt)) !== i.date) i.takenAt = null;
  }
  i.recordedAt = timestamp(i.recordedAt, at + ' 操作日時');
  if (i.takenAt !== null) i.takenAt = timestamp(i.takenAt, at + ' 服薬日時');
  else check(i.slot !== null, at + ' 頓服の時刻');
  if (i.legacy === true) {
    check(meds.get(1)?.legacy && i.version === null && i.dose === null, at + ' 旧実績');
    return;
  }
  if ('legacy' in i) check(i.legacy === false, at + ' 旧実績');
  if (i.takenAt!==null) check(todayKey(new Date(i.takenAt))===i.date, at+' 服薬日時と記録日');
  const med = meds.get(i.version);
  check(!!med && (i.slot === null ? med.kind === 'prn' : med.slots.includes(i.slot)), at + ' 予定版・時間帯');
  check(nonempty(i.name) && i.name === med.name && i.unit === (med.unit??''), at + ' 薬名・単位');
  check(i.dose === (doseAt(med, i.slot)??null) && (positive(i.dose) || (med.legacy && i.dose === null)), at + ' 服薬量');
}

// 戻り値は入力から独立したコピー。検査後の変更が確定処理へ割り込まないようにする。
export async function prepareBackup(input) {
  check(object(input) && input.app === 'okusuri-check', '控え', 'このアプリの控えではありません。');
  check(input.format === 1 || input.format === 2, '控え', '対応していない形式です。');
  // structuredClone は iOS 15.3 以前にないため、JSON で複製する（控えはもともと JSON のみ）。
  const data = JSON.parse(JSON.stringify(input));
  const old = data.format === 1;
  check(Array.isArray(data.medicines) && Array.isArray(data.intakes), '薬・記録一覧');
  check(old || (Number.isSafeInteger(data.revision) && data.revision >= 0), '控えの世代');
  data.exportedAt = timestamp(data.exportedAt, '書き出し日時');
  validateSettings(data.settings, old);
  const versions = new Map();
  for (const [n, m] of data.medicines.entries()) {
    const at = '薬 ' + (n + 1) + '件目';
    check(object(m) && !versions.has(m.id), at + ' ID', '薬の形式が不正かIDが重複しています。');
    if (old) {
      check(m.history === undefined && m.version === undefined, at + ' 旧版の予定');
      Object.assign(m, { legacy: true, version: 1 });
    }
    validateMedicine(m, at);
    if (m.photo != null) await decodePhoto(m.photo, at + ' 写真');
    const history = m.history ?? [];
    check(Array.isArray(history) && history.length === m.version - 1, at + ' 予定履歴');
    const byVersion = new Map();
    let from = '';
    for (const [j, v] of [...history, m].entries()) {
      if (v !== m) {
        check(object(v) && v.history == null && v.photo == null, at + ' 履歴の形式');
        validateMedicine(v, at + ' 履歴 ' + (j + 1));
      }
      check(v.id === m.id && v.version === j + 1 && (j === 0 || (v.effectiveFrom && v.effectiveFrom >= from)),
        at + ' 予定履歴の順序');
      from = v.effectiveFrom ?? '';
      byVersion.set(v.version, v);
    }
    versions.set(m.id, byVersion);
  }
  const ids = new Set(), seen = new Set();
  for (const [n, i] of data.intakes.entries()) {
    const at = '記録 ' + (n + 1) + '件目';
    validateIntake(i, at, old, versions, seen);
    check(!ids.has(i.id), at + ' ID', '記録IDが重複しています。');
    ids.add(i.id);
  }
  // IndexedDBの主キー順に合わせ、復元取引内の再読込で全件照合する。
  for (const rows of [data.medicines, data.intakes]) rows.sort((a, b) => a.id - b.id);
  return { ...data, format: 2, revision: old ? 0 : data.revision };
}

// 控えは信頼できない入力。DBを開く前に構造、参照、予定、写真を全件検査する。
import { SLOTS, validDate, units, makePlan, doseAt, intakeVersion, within, MEAL_SLOTS, TIMINGS } from './plan.js';
import { todayKey, DAY_START_HOUR, SLOT_LABEL, prnGap } from './rules.js';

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

function localDay(utc, offsetMinutes) {
  return new Date(Date.parse(utc)+(offsetMinutes-DAY_START_HOUR*60)*60000).toISOString().slice(0,10);
}
function plausibleDay(utc,date) {
  // 以前の控えには時差がない。世界のどの時差でも成立しない日付だけを拒否する。
  return localDay(utc,-14*60)<=date && date<=localDay(utc,14*60);
}
function validateLocal(stamp,utc,at) {
  check(object(stamp) && utc!==null && Number.isInteger(stamp.offsetMinutes) && Math.abs(stamp.offsetMinutes)<=14*60
    && (stamp.timeZone===null || (nonempty(stamp.timeZone) && /^[a-zA-Z0-9._+:/-]{1,100}$/.test(stamp.timeZone)))
    && stamp.local===new Date(Date.parse(utc)+stamp.offsetMinutes*60000).toISOString().slice(0,-1),
    at,'現地日時・時差を確認してください。');
}
// 明示的な +09:00 などが残る旧控えだけは、その時差をUTC正規化の前に拾う。
// Z は旧アプリが現地にかかわらず出力していたので、当時の時差とみなさない。
function explicitLocal(original,utc) {
  const match=/([+-])(\d\d):(\d\d)$/.exec(original);
  if(!match) return null;
  const offsetMinutes=(match[1]==='-'?-1:1)*(Number(match[2])*60+Number(match[3]));
  return {local:new Date(Date.parse(utc)+offsetMinutes*60000).toISOString().slice(0,-1),offsetMinutes,timeZone:null};
}

function amount(value, at, isDose = true) {
  check(positive(value) && (!isDose || value < 1e6), at);
  try { return units(value); } catch (e) { throw new Error(at + '：' + e.message); }
}

export function validateSettings(settings, old = false) {
  check(object(settings) && Object.keys(settings).every(k => ['deadlines', 'ack', 'removed'].includes(k)), '設定');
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
  if ('removed' in settings) {
    const r = settings.removed;
    check(!old && Array.isArray(r) && r.length <= 100000 && r.every(positiveId)
      && r.every((v, i) => i === 0 || v > r[i - 1]), '設定・削除した薬の番号');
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
  for (const key of ['startSlot', 'commonSlot', 'stopSlot']) {
    if (m[key] != null) check(slot(m[key]), at + ' ' + key);
  }
  if (m.stopSlot != null) check(m.stopDate != null, at + ' 中止の時間帯');
  if (m.pauses != null) {
    check(Array.isArray(m.pauses) && m.pauses.length <= 1000 && m.pauses.every(p => object(p)
      && Object.keys(p).length === 3 && day(p.date) && day(p.until) && p.date < p.until
      && (p.slot === null || slot(p.slot))), at + ' 中止していた期間');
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
  // 飲む間隔（k日ごと）：定時薬だけ、1〜30の整数。旧版から移した薬は毎日（1）だけ。
  if (m.intervalDays != null) {
    check(regular && Number.isInteger(m.intervalDays) && m.intervalDays >= 1 && m.intervalDays <= 30
      && (!m.legacy || m.intervalDays === 1), at + ' 飲む間隔');
  }
  // 食事との関係：朝・昼・晩のうち、その薬が飲む時間帯にだけ付けられる（寝る前は不可）。
  if (m.timings != null) {
    check(regular && object(m.timings) && Object.keys(m.timings).length > 0
      && Object.entries(m.timings).every(([k, v]) => MEAL_SLOTS.includes(k) && m.slots.includes(k) && TIMINGS.includes(v)),
      at + ' 食事との関係');
  }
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
  const originalTaken=i.takenAt, originalRecorded=old?i.takenAt:i.recordedAt;
  if (old) {
    i.legacy = true;
    i.version = null;
    i.dose = null;
    i.recordedAt = timestamp(i.takenAt, at + ' 旧記録日時');
    if (i.slot !== null && !plausibleDay(i.recordedAt,i.date)) i.takenAt = null;
  }
  i.recordedAt = timestamp(i.recordedAt, at + ' 操作日時');
  if (i.takenAt !== null) i.takenAt = timestamp(i.takenAt, at + ' 服薬日時');
  else check(i.slot !== null, at + ' 頓服の時刻');
  if(!('recordedLocal' in i) && !('takenLocal' in i)) {
    const recorded=explicitLocal(originalRecorded,i.recordedAt);
    const taken=i.takenAt && explicitLocal(originalTaken,i.takenAt);
    if(recorded && (!i.takenAt || (taken && localDay(i.takenAt,taken.offsetMinutes)===i.date))) {
      i.recordedLocal=recorded;
      i.takenLocal=taken;
    }
  }
  if(i.slot===null) {
    const key=[i.medicineId,i.takenAt].join('/');
    check(!seen.has(key),at,'同じ薬・同じ時刻の頓服が重複しています。');
    seen.add(key);
  }
  if('recordedLocal' in i || 'takenLocal' in i) {
    validateLocal(i.recordedLocal,i.recordedAt,at+' 操作日時');
    if(i.takenAt!==null) {
      validateLocal(i.takenLocal,i.takenAt,at+' 服薬日時');
      check(localDay(i.takenAt,i.takenLocal.offsetMinutes)===i.date,at+' 服薬日時と記録日');
    } else check(i.takenLocal===null,at+' 服薬日時');
  }
  if('reviewReasons' in i) check(Array.isArray(i.reviewReasons) &&
    i.reviewReasons.every(s=>nonempty(s) && s.length<=300),at+' 要確認の印');
  if (i.legacy === true) {
    check(meds.get(1)?.legacy && i.version === null && i.dose === null, at + ' 旧実績');
    return;
  }
  if ('legacy' in i) check(i.legacy === false, at + ' 旧実績');
  if (i.takenAt!==null && !i.takenLocal) check(plausibleDay(i.takenAt,i.date), at+' 服薬日時と記録日');
  const med = meds.get(i.version);
  check(!!med && (i.slot === null ? med.kind === 'prn' : med.slots.includes(i.slot)), at + ' 予定版・時間帯');
  check(nonempty(i.name) && i.name === med.name && i.unit === (med.unit??''), at + ' 薬名・単位');
  check(i.dose === (doseAt(med, i.slot)??null) && (positive(i.dose) || (med.legacy && i.dose === null)), at + ' 服薬量');
}

// 構造検査を通った控えを対象に、当時の予定と照合する。控えに元々あった印は信頼しない。
export function reviewIssues(data) {
  const meds=new Map(data.medicines.map(m=>[m.id,m]));
  const plans=new Map(), prns=new Map();
  const mark=(i,reason)=>{(i.reviewReasons??=[]).push(reason);};
  for(const i of data.intakes) {
    delete i.reviewReasons;
    const source=meds.get(i.medicineId);
    const m=intakeVersion(source,i);
    // 改訂当日に変更前の内容で記録済みの場合は、古い版の実績も正当。
    const until=m.version===source.version ? null : (source.history?.[m.version]??source).effectiveFrom;
    if((m.effectiveFrom && i.date<m.effectiveFrom) || (until && i.date>until))
      mark(i,'予定版の適用期間外');
    // 中止の後に実際に記録した実績は、利用者の判断で残す正当な記録として扱う（v2.0.5）。
    if(m.startDate && i.date<m.startDate) mark(i,'開始前の記録');
    else if(i.slot!==null) {
      if(m.kind!=='regular'||!m.slots.includes(i.slot)) mark(i,'処方と時間帯が不一致');
      else if(!m.legacy) {
        if(!plans.has(m)) plans.set(m,makePlan(m));
        if(!within(plans.get(m),i.date,i.slot)) mark(i,'定時薬の処方期間外');
      }
    } else if(m.kind!=='prn') mark(i,'処方と薬の種別が不一致');
    if(!i.takenLocal && i.takenAt && todayKey(new Date(i.takenAt))!==i.date) mark(i,'旧記録の時差が不明・記録日と端末表示が不一致');
    if(i.slot===null) {
      if(!prns.has(source)) prns.set(source,[]);
      prns.get(source).push(i);
    }
  }
  for(const [source,rows] of prns) {
    rows.sort((a,b)=>Date.parse(a.takenAt)-Date.parse(b.takenAt));
    const counts=new Map();
    for(const [j,i] of rows.entries()) {
      const med=intakeVersion(source,i);
      const count=(counts.get(i.date)||0)+1;
      counts.set(i.date,count);
      if(med.maxPerDay && count>med.maxPerDay) mark(i,'頓服の1日上限超過');
      if(j===0) continue;
      const gap=prnGap(med,source,rows[j-1],Date.parse(i.takenAt));
      if(gap.short) mark(i,'頓服の登録間隔未満');
      if(gap.near) mark(i,'5分以内の頓服記録あり');
    }
  }
  return data.intakes.filter(i=>i.reviewReasons).map(i=>
    [i.date,i.name||meds.get(i.medicineId).name,SLOT_LABEL[i.slot]||'頓服',i.reviewReasons.join('、')].join('　'));
}

// 戻り値は入力から独立したコピー。検査後の変更が確定処理へ割り込まないようにする。
export async function prepareBackup(input) {
  check(object(input) && input.app === 'okusuri-check', '控え', 'このアプリの控えではありません。');
  // 形式 1：旧版 ／ 2：v2.0 ／ 3：v2.1（飲む間隔・食事との関係を追加）。読み込んだ控えは形式 3 として扱う。
  check([1, 2, 3].includes(input.format), '控え', '対応していない形式です。');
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
  for (const id of data.settings.removed ?? []) check(!versions.has(id), '設定・削除した薬の番号', '残っている薬と番号が重なっています。');
  const ids = new Set(), seen = new Set();
  for (const [n, i] of data.intakes.entries()) {
    const at = '記録 ' + (n + 1) + '件目';
    validateIntake(i, at, old, versions, seen);
    check(!ids.has(i.id), at + ' ID', '記録IDが重複しています。');
    ids.add(i.id);
  }
  // IndexedDBの主キー順に合わせ、復元取引内の再読込で全件照合する。
  for (const rows of [data.medicines, data.intakes]) rows.sort((a, b) => a.id - b.id);
  return { ...data, format: 3, revision: old ? 0 : data.revision };
}

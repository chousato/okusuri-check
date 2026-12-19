// 判定のきまり（設計書 5章）。画面や保存には触らない「計算だけ」の部品なので、自動テストで確かめる。

import { SLOTS, makePlan, within, versionOn, doseAt, lastOf, intakeVersion, timingRank, nextDosingDate, plus } from './plan.js';
export { SLOTS };
export const SLOT_LABEL = { morning: '朝', noon: '昼', evening: '晩', bedtime: '寝る前' };
export const DEFAULT_DEADLINES = { morning: '10:00', noon: '15:00', evening: '21:00', bedtime: '24:00' };

/** Date → '2026-12-12'（端末の時刻で） */
export function dateKey(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 1日の区切り（朝3時）。0時〜3時前は「前の日」として扱う。
 * 寝る前の薬を日付が変わってから飲んでも、前の日の分として記録できるようにするため。
 */
export const DAY_START_HOUR = 3;

/** 記録上の「今日」：3時より前なら前の日 */
export function todayKey(now) {
  return dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - DAY_START_HOUR, now.getMinutes()));
}

/** 記録上の「今日」の中での時刻（分）。0時〜3時前は 24:00 以降として数える（例 0:30 → 24:30 = 1470） */
export function minutesOfDay(now) {
  const m = now.getHours() * 60 + now.getMinutes();
  return now.getHours() < DAY_START_HOUR ? m + 24 * 60 : m;
}

/** '2026-12-12' に日数を足す */
export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d + n));
}

/** '10:30' → 630（分） */
export function toMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

// 中止は「日付＋時間帯」から先を止める。指定した時間帯そのものも中止に含む（朝＜昼＜晩＜寝る前）。
// 頓服（時間帯なし）はその日から中止。時間帯の指定がない旧形式の中止は、その日の朝からとみなす。
function reached(date, slot, fromDate, fromSlot) {
  if (date !== fromDate) return date > fromDate;
  return !slot || SLOTS.indexOf(slot) >= SLOTS.indexOf(fromSlot || 'morning');
}

/**
 * その日・時間帯が中止に当たるか。
 * med は薬の本体（今の版）。中止の指定は処方の版と別に持つため、過去の版の期間にも効く。
 * pauses は「今日から再開」で閉じた中止期間（until の日から再開）。
 * version には v2.0.4 以前の「版ごとの中止」を持つ過去の版を渡す。
 */
export function stoppedAt(med, date, slot = null, version = med) {
  if (med.stopDate && reached(date, slot, med.stopDate, med.stopSlot)) return true;
  if (Array.isArray(med.pauses)) {
    for (const p of med.pauses) if (date < p.until && reached(date, slot, p.date, p.slot)) return true;
  }
  return version !== med && !!version?.stopDate && reached(date, slot, version.stopDate, version.stopSlot);
}

/** 中止の時点を過ぎ、その日から先の予定がない薬（「中止した薬」の一覧に入る） */
export function stoppedBy(med, date) {
  if (!med.stopDate) return false;
  return med.stopDate < date || (med.stopDate === date && (med.kind !== 'regular' || (med.stopSlot || 'morning') === 'morning'));
}

/** その日に1回でも飲む予定がある薬か（飲み始めた日 ≦ その日、かつ中止に当たらない時間帯がある） */
export function isActiveOn(med, date, source = med) {
  if (med.startDate && med.startDate > date) return false;
  if (med.kind === 'prn') return !stoppedAt(source, date, null, med);
  return SLOTS.some((s) => !stoppedAt(source, date, s, med));
}

// 時間帯の順に並べ、同じ時間帯の中は食前の薬を先にする（同じ順位なら元の並びのまま）。
function bySlot(a, b) {
  return SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot) || timingRank(a.med, a.slot) - timingRank(b.med, b.slot);
}

/** その日に飲む定時薬を「薬×時間帯」の組で返す（時間帯の順） */
export function scheduledItems(meds, date) {
  const out = [];
  for (const source of meds) {
    const med = versionOn(source,date);
    if (!med || med.kind !== 'regular' || (med.startDate && med.startDate > date)) continue;
    const plan = !med.legacy && (med.days!=null || med.total!=null) ? makePlan(med) : null;
    for (const slot of SLOTS) {
      if (med.slots?.includes(slot) && (!plan || within(plan,date,slot)) && !stoppedAt(source,date,slot,med)) {
        out.push({med:med.doses ? {...med,dose:doseAt(med,slot)} : med, slot});
      }
    }
  }
  return out.sort(bySlot);
}

/**
 * 数日おきの薬のうち、今日は飲まない日のもの（処方期間内で、中止していない薬）。
 * 戻り値は [{med, next}]。next は次に飲む日（処方期間内・中止前）。なければ null。
 */
export function restingMeds(meds, date) {
  const dosing = new Set(scheduledItems(meds, date).map((i) => i.med.id));
  const out = [];
  for (const source of meds) {
    const med = versionOn(source, date);
    if (!med || med.kind !== 'regular' || med.legacy || (med.intervalDays ?? 1) < 2 || dosing.has(med.id)) continue;
    const plan = makePlan(med);
    if (date < plan.first.date || date > plan.last.date || !isActiveOn(med, date, source)) continue;
    let next = nextDosingDate(plan, plus(date, 1));
    if (next && med.slots.every((s) => stoppedAt(source, next, s, med))) next = null;
    out.push({ med, next });
  }
  return out;
}

/** その日に使える頓服薬 */
export function prnMeds(meds, date) {
  const out = [];
  for (const source of meds) {
    const m = versionOn(source, date);
    if (m?.kind === 'prn' && isActiveOn(m, date, source)) out.push(m);
  }
  return out;
}

/** 薬のある時間帯だけを返す（寝る前の薬がなければ「寝る前」を出さない：F-37） */
export function visibleSlots(meds, date) {
  const items = scheduledItems(meds, date);
  return SLOTS.filter((s) => items.some((i) => i.slot === s));
}

export function findIntake(intakes, medicineId, date, slot) {
  return intakes.find((i) => i.medicineId === medicineId && i.date === date && i.slot === slot) || null;
}

/** 締め時刻を「過ぎた」か（ちょうどの時刻はまだ過ぎていない） */
export function deadlinePassed(slot, now, deadlines = DEFAULT_DEADLINES) {
  return minutesOfDay(now) > toMinutes(deadlines[slot] ?? DEFAULT_DEADLINES[slot]);
}

/**
 * 1つの「薬×時間帯」の状態。
 * taken：飲んだ ／ missed：飲み忘れ ／ pending：まだ（締め時刻前） ／ future：未来の日
 */
export function itemStatus(item, intakes, date, now, deadlines = DEFAULT_DEADLINES) {
  const intake = findIntake(intakes, item.med.id, date, item.slot);
  if (intake) return { state: 'taken', intake };
  const today = todayKey(now);
  if (date < today) return { state: 'missed' };
  if (date > today) return { state: 'future' };
  return { state: deadlinePassed(item.slot, now, deadlines) ? 'missed' : 'pending' };
}

/** 今日の飲み忘れを時間帯ごとにまとめる { morning: [med, ...], ... } */
export function missedToday(meds, intakes, now, deadlines = DEFAULT_DEADLINES) {
  const date = todayKey(now);
  const result = {};
  for (const item of scheduledItems(meds, date)) {
    if (itemStatus(item, intakes, date, now, deadlines).state === 'missed') {
      (result[item.slot] ||= []).push(item.med);
    }
  }
  return result;
}

/** 定時薬の重複確認：同じ薬・日・時間帯の記録がすでにあれば重複（F-33） */
export function checkRegular(intakes, medicineId, date, slot) {
  const existing = findIntake(intakes, medicineId, date, slot);
  return existing ? { ok: false, reason: 'duplicate', intake: existing } : { ok: true };
}

// 変更前後のどちらの処方にも反しないか、各実績の予定版を参照する。
export function prnGap(med, source, record, time) {
  const other=intakeVersion(source,record);
  const hours=Math.max(med.minIntervalHours||0,other?.minIntervalHours||0);
  const ms=Math.abs(time-Date.parse(record.takenAt));
  return {hours,ms,short:ms<hours*3600000,near:ms<=5*60000};
}

/** 間隔の不足と、間隔未設定でも確認する近接記録は区別する。 */
export function checkPrn(med, intakes, now, source=med) {
  const date = todayKey(now);
  const mine = intakes
    .filter((i) => i.medicineId === med.id && !i.slot)
    .sort((a, b) => new Date(a.takenAt)-new Date(b.takenAt));
  const todayCount = mine.filter((i) => i.date === date).length;
  if(mine.some(i=>Date.parse(i.takenAt)===+now)) return {ok:false,reason:'duplicate'};
  if (med.maxPerDay && todayCount >= med.maxPerDay) {
    return { ok: false, reason: 'max', count: todayCount, max: med.maxPerDay };
  }
  const last = lastOf(mine, i=>Date.parse(i.takenAt)<now);
  const following = mine.find(i=>Date.parse(i.takenAt)>now);
  const warnings=[];
  let violation;
  for(const record of [last,following]) {
    if(!record) continue;
    const gap=prnGap(med,source,record,now);
    const side=record===last?'前':'後';
    if(gap.short) {
      warnings.push(side+'の記録との間隔が登録した'+gap.hours+'時間より短くなります。');
      violation=record===last ? {reason:'interval',lastAt:new Date(last.takenAt),
        nextAt:new Date(Date.parse(last.takenAt)+gap.hours*3600000)} :
        {reason:'following',following:new Date(following.takenAt)};
    }
    if(gap.near) warnings.push('この時刻の'+side+'5分以内に同じ薬の記録があります。重複していませんか？');
  }
  if(violation) return {ok:false,...violation,warnings};
  return {ok:true,count:todayCount,warnings};
}

/** まとめた印：none 予定なし ／ future 未来 ／ all 全部飲んだ ／ missed 飲み忘れあり ／ pending まだ途中 */
function summarize(states) {
  if (states.length === 0) return 'none';
  if (states.every((s) => s === 'future')) return 'future';
  if (states.includes('missed')) return 'missed';
  if (states.every((s) => s === 'taken')) return 'all';
  return 'pending';
}

/** カレンダーの日の印 */
// 予定から外れた後も記録済みの行はカレンダーで参照できる。
export function dayItems(meds,intakes,date) {
  const items=scheduledItems(meds,date);
  for(const rec of intakes) {
    if(rec.date!==date || !rec.slot) continue;
    let item=items.find(i=>i.slot===rec.slot && i.med.id===rec.medicineId);
    const med=meds.find(m=>m.id===rec.medicineId);
    if (!med) continue;
    const old=med.history?.find(m=>m.version===rec.version) || versionOn(med,date) || med;
    const snapshot={...old,name:rec.name || old.name,dose:rec.dose ?? null,unit:rec.unit||old.unit,
      note:rec.dose==null?'当時の量は不明':old.note};
    if(item) item.med=snapshot;
    else items.push({med:snapshot,slot:rec.slot});
  }
  return items.sort(bySlot);
}
export function dayMark(meds, intakes, date, now, deadlines = DEFAULT_DEADLINES) {
  return summarize(dayItems(meds, intakes, date).map((it) => itemStatus(it, intakes, date, now, deadlines).state));
}

/** 週表示のますの印（日×時間帯） */
export function slotMark(meds, intakes, date, slot, now, deadlines = DEFAULT_DEADLINES) {
  return summarize(dayItems(meds, intakes, date)
    .filter((it) => it.slot === slot)
    .map((it) => itemStatus(it, intakes, date, now, deadlines).state));
}

/** 今の時間帯（締め時刻をまだ過ぎていない最初の時間帯。全部過ぎたら最後） */
export function currentSlot(slots, now, deadlines = DEFAULT_DEADLINES) {
  return slots.find((s) => !deadlinePassed(s, now, deadlines)) ?? slots[slots.length - 1] ?? null;
}

// カレンダー描画1回につき全履歴を1回だけ走査する。
export function byDate(logs){
  const days=new Map();
  for(const record of logs){
    if(!days.has(record.date))days.set(record.date,[]);
    days.get(record.date).push(record);
  }
  return date=>days.get(date)||[];
}

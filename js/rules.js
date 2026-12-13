// 判定のきまり（設計書 5章）。画面や保存には触らない「計算だけ」の部品なので、自動テストで確かめる。

import { SLOTS, makePlan, within, versionOn, doseAt, lastOf } from './plan.js';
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

/** その日に飲む予定の薬か（飲み始めた日 ≦ その日 ＜ 中止した日） */
export function isActiveOn(med, date) {
  if (med.startDate && med.startDate > date) return false;
  if (med.stopDate && med.stopDate <= date) return false;
  return true;
}

/** その日に飲む定時薬を「薬×時間帯」の組で返す（時間帯の順） */
export function scheduledItems(meds, date) {
  const out = [];
  for (const source of meds) {
    const med = versionOn(source,date);
    if (!med || med.kind !== 'regular' || !isActiveOn(med,date)) continue;
    const plan = !med.legacy && (med.days!=null || med.total!=null) ? makePlan(med) : null;
    for (const slot of SLOTS) {
      if (med.slots?.includes(slot) && (!plan || within(plan,date,slot))) {
        out.push({med:med.doses ? {...med,dose:doseAt(med,slot)} : med, slot});
      }
    }
  }
  return out.sort((a,b)=>SLOTS.indexOf(a.slot)-SLOTS.indexOf(b.slot));
}

/** その日に使える頓服薬 */
export function prnMeds(meds, date) {
  return meds.map(m=>versionOn(m,date)).filter((m) => m?.kind === 'prn' && isActiveOn(m, date));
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

/** 頓服薬の確認：1日の上限回数・前回からの間隔（F-34） */
export function checkPrn(med, intakes, now) {
  const date = todayKey(now);
  const mine = intakes
    .filter((i) => i.medicineId === med.id && !i.slot)
    .sort((a, b) => new Date(a.takenAt)-new Date(b.takenAt));
  const todayCount = mine.filter((i) => i.date === date).length;
  if (med.maxPerDay && todayCount >= med.maxPerDay) {
    return { ok: false, reason: 'max', count: todayCount, max: med.maxPerDay };
  }
  const following = mine.find(i => new Date(i.takenAt)>now);
  if (following && med.minIntervalHours && new Date(following.takenAt)-now < med.minIntervalHours*3600000) {
    return {ok:false,reason:'following',following:new Date(following.takenAt)};
  }
  const last = lastOf(mine, i=>new Date(i.takenAt)<=now);
  if (med.minIntervalHours && last) {
    const lastAt = new Date(last.takenAt);
    const nextAt = new Date(lastAt.getTime() + med.minIntervalHours * 3600 * 1000);
    if (now < nextAt) return { ok: false, reason: 'interval', lastAt, nextAt };
  }
  return { ok: true, count: todayCount };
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
  return items.sort((a,b)=>SLOTS.indexOf(a.slot)-SLOTS.indexOf(b.slot));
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

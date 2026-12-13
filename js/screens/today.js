// 今日の薬（設計書 3.1）。薬1つずつ「飲んだ」を記録し、重複は警告で止める。
import { add } from '../ui.js';
import {addIntake,removeIntake} from '../records.js';
import {makePlan} from '../plan.js';
import {actualTime,balance,message} from '../ui.js';
import { state, save, refresh, go } from '../app.js';
import { backupDue } from './settings.js';
import {
  SLOT_LABEL, addDays, dayItems, prnMeds, visibleSlots, itemStatus, currentSlot, checkRegular, checkPrn, todayKey } from '../rules.js';
import { h, alertBox, confirmBox, toast, formatDateJa, formatTime, formatDose, photoEl } from '../ui.js';

let busy = false; // 2回続けて押されても1回だけ記録する

export function renderToday(main) {
  const now = new Date();
  const date = todayKey(now);
  add(main, 
    h('p', { class: 'date-title', text: `${formatDateJa(date)}の お薬` }),
    h('p', { class: 'muted', text: `いま ${formatTime(now)}` }),
  );

  const slots = visibleSlots(state.meds, date);
  const prns = prnMeds(state.meds, date);
  if(backupDue(now))add(main,h('div',{class:'notice'},
    h('p',{text:'控えを2週間以上保存していません。端末の故障に備えて、控えを保存してください。'}),
    h('button',{type:'button',class:'wide',text:'設定で控えを保存する',onclick:()=>go('settings')})));

  const ending=state.meds.filter(m=>!m.stopDate&&m.kind==='regular'&&!m.legacy)
    .map(m=>({m,last:makePlan(m).last})).filter(({last})=>last.date===date||last.date===addDays(date,-1));
  if(ending.length)add(main,h('div',{class:'notice'},
    h('strong',{text:'最終予定と残量の確認'}),
    ending.map(({m,last})=>h('p',{text:m.name+'　'+(last.date===date?'今日':'昨日')+'の'+SLOT_LABEL[last.slot]+'までの予定 ／ '+balance(m,state.intakes)})),
    h('p',{class:'small',text:'残っている薬や今後の予定が分からないときは医師・薬剤師にご相談ください。'})));
  if (slots.length === 0 && prns.length === 0) {
    add(main, 
      h('div', { class: 'notice' },
        h('p', { text: state.meds.length?'今日の定時薬の予定はありません。':'今日飲むお薬は、まだ登録されていません。' }),
        h('button', { type: 'button', class: 'primary wide', text: state.meds.length?'お薬リストで予定を確認':'お薬を登録する', onclick: () => go('meds') })),
    );
    return;
  }

  const items = dayItems(state.meds, state.intakes, date);
  const cur = currentSlot(slots, now, state.deadlines);

  for (const slot of slots) {
    const slotItems = items.filter((i) => i.slot === slot);
    const deadline = state.deadlines[slot];
    add(main, h('section', { class: `slot ${slot === cur ? 'current' : ''}`, 'aria-label': SLOT_LABEL[slot] },
      h('div', { class: 'slot-head' },
        h('span', { text: `${SLOT_LABEL[slot]}の薬` }),
        h('span', { class: 'deadline', text: deadline === '24:00' ? '（その日のうちに）' : `（${deadline} までに）` })),
      h('div', { class: 'slot-body' }, slotItems.map((item) => regularCard(item, date, now))),
    ));
  }

  if (prns.length) {
    add(main, h('section', { class: 'slot', 'aria-label': '頓服薬' },
      h('div', { class: 'slot-head' }, h('span', { text: '必要なときに飲む薬（頓服）' })),
      h('div', { class: 'slot-body' }, prns.map((m) => prnCard(m, date))),
    ));
  }
}

function regularCard(item, date, now) {
  const st = itemStatus(item, state.intakes, date, now, state.deadlines);
  const stateText = {
    taken: () => `✓ 記録済み　${actualTime(st.intake.takenAt)}`,
    missed: () => '！ 未記録（飲み忘れの可能性）',
    pending: () => 'まだ（飲んだら押してください）',
  }[st.state]();
  return h('button', {
    type: 'button',
    class: `med-card ${st.state}`,
    'aria-label': `${item.med.name}　${formatDose(item.med)}　${stateText}`,
    onclick: () => onTapRegular(item, date, state.revision),
  },
  photoEl(item.med),
  h('div', { class: 'info' },
    h('div', { class: 'name', text: item.med.name }),
    h('div', { class: 'dose', text: formatDose(item.med) }),
    !item.med.legacy?h('p',{class:'small',text:balance(item.med,state.intakes)}):null,
    item.med.note&&item.med.dose!=null?h('p',{class:'small',text:item.med.note}):null,
    h('div', { class: 'state', text: stateText })));
}

async function onTapRegular(item, date, revision) {
  if (busy) return;
  busy = true;
  try {
    if(date!==todayKey(new Date())||revision!==state.revision)throw Error('日付か記録が変わりました。最新の予定を確認してください。');
    const check = checkRegular(state.intakes, item.med.id, date, item.slot);
    if (!check.ok) {
      // 重複の警告（F-33）：二重には記録しない
      const answer = await alertBox({
        kind: 'warn',
        mark: '⛔',
        title: 'この薬は記録済みです',
        lines: [
          { text: item.med.name, strong: true },
          `${actualTime(check.intake.takenAt)} に記録があります（${SLOT_LABEL[item.slot]}の分）`,
          '同じ時間帯に重ねて記録できません。',
        ],
        buttons: [
          { label: 'わかりました', value: 'ok', class: 'primary' },
          { label: '記録を取り消す', value: 'undo', class: 'danger' },
        ],
      });
      if (answer === 'undo') await undoIntake(check.intake, item.med.name,revision);
      return;
    }
    await save(data=>addIntake(data,{id:item.med.id,date,slot:item.slot,fromToday:true}));
    toast(`記録しました：${item.med.name}`);
    await refresh();
  } catch(e){await message(e);await refresh();} finally {
    busy = false;
  }
}

export async function undoIntake(intake, name, revision=state.revision) {
  const ok = await confirmBox('記録を取り消しますか？', [name, `${intake.date} 分（${actualTime(intake.takenAt)}）の記録を消します。`], '取り消す', 'danger primary');
  if (!ok) return false;
  try{await save(data=>removeIntake(data,intake),revision);}catch(e){await message(e);return false;}
  toast('取り消しました');
  await refresh();
  return true;
}

function prnCard(med, date) {
  const todays = state.intakes
    .filter((i) => i.medicineId === med.id && i.date === date && !i.slot)
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  const limits = [
    med.maxPerDay ? `1日 ${med.maxPerDay}回まで` : '上限未設定',
    med.minIntervalHours ? `${med.minIntervalHours}時間あける` : '間隔未設定',
  ].filter(Boolean).join('・');
  return h('div', { class: 'med-card' },
    photoEl(med),
    h('div', { class: 'info' },
      h('div', { class: 'name', text: med.name }),
      h('div', { class: 'dose', text: formatDose(med) + (limits ? `（${limits}）` : '') }),
      h('div', { class: 'state', text: todays.length ? `今日 ${todays.length}回：${todays.map((i) => actualTime(i.takenAt)).join('、')}` : '今日はまだ記録がありません' }),
      h('p',{class:'small',text:balance(med,state.intakes)+(med.note?'　'+med.note:'')}),
      h('div', { class: 'prn-actions' },
        h('button', { type: 'button', class: 'primary', text: '今飲んだ', onclick: () => onTapPrn(med, date) }))));
}

async function onTapPrn(med, date) {
  if (busy) return;
  busy = true;
  try {
    const now = new Date();
    if(todayKey(now)!==date)throw Error('日付が変わりました。もう一度ご確認ください。');
    const check = checkPrn(med, state.intakes, now);
    if (!check.ok) {
      const lines = [{ text: med.name, strong: true }];
      if (check.reason === 'max') {
        lines.push(`今日はもう ${check.count}回 飲んでいます（1日 ${check.max}回まで）。`);
      } else if(check.reason==='following'){
        lines.push('後の記録との間隔を確認してください。');
      } else {
        lines.push(`前回の記録 ${actualTime(check.lastAt)}。`, `登録した間隔の経過日時は ${actualTime(check.nextAt)} です。`);
      }
      await alertBox({
        kind: 'warn', mark: '⛔', title: '登録した条件を確認してください', lines,
        note: 'つらいときは、医師・薬剤師に相談してください。',
      });
      return;
    }
    await save(data=>addIntake(data,{id:med.id,date,slot:null,fromToday:true}));
    toast(`記録しました：${med.name}`);
    await refresh();
  } catch(e){await message(e);await refresh();} finally {
    busy = false;
  }
}

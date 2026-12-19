// お薬リスト（設計書 3.5）。登録・修正・中止・中止の取り消し・削除。
import { add } from '../ui.js';
import { makePlan, dosingDay, nextDosingDate } from '../plan.js';
import { cancelStop, resumeMedicine } from '../records.js';
import { deleteMedicine } from './medform.js';
import { balance, period, message } from '../ui.js';
import { state, save, refresh, go } from '../app.js';
import { SLOT_LABEL, todayKey, stoppedBy } from '../rules.js';
import { h, confirmBox, toast, formatDose, photoEl, stopText, whenText, timingText, formatDateJa } from '../ui.js';

let showStopped = false;

export function renderMeds(main) {
  const today = todayKey(new Date());
  // 中止の日時が来るまでは「登録した薬」に残し、「〇日の昼から中止予定」と添える。
  const active = state.meds.filter((m) => !stoppedBy(m, today));
  const stopped = state.meds.filter((m) => stoppedBy(m, today));

  add(main, 
    h('h1', { text: 'お薬リスト' }),
    h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'primary', text: '📷 QRコードで登録', onclick: () => go('qrScan', { reset: true }) }),
      h('button', { type: 'button', class: 'primary', text: '📄 明細の写真から登録', onclick: () => go('ocrScan', { reset: true }) }),
      h('button', { type: 'button', class: 'primary', text: '✏️ 手で入力して登録', onclick: () => go('medEdit') })),
    h('p', { class: 'muted small', text: 'QRコードは、薬局でもらうお薬手帳シールや明細書に印刷されていることがあります。' }),
    h('h2', { text: `登録した薬（${active.length}）` }),
  );

  if (active.length === 0) add(main, h('p', { class: 'muted', text: 'まだ登録されていません。' }));
  for (const m of active) add(main, medRow(m, () => go('medEdit', { id: m.id })));

  if (stopped.length) {
    add(main, h('button', {
      type: 'button', class: 'wide', text: showStopped ? '中止した薬を隠す' : `中止した薬を見る（${stopped.length}）`,
      onclick: () => { showStopped = !showStopped; refresh(); },
    }));
    if (showStopped) {
      add(main, h('h2', { text: '中止した薬' }));
      for (const m of stopped) {
        add(main, h('div', { class: 'card off' },
          h('p', { class: 'name', text: m.name }),
          h('p', { class: 'muted', text: stopText(m, true) }),
          h('div',{class:'btn-row'},
            h('button',{text:'中止を取り消す',onclick:()=>resume(m,true)}),
            h('button',{text:'今日から再開',onclick:()=>resume(m,false)})),
          h('button',{class:'wide danger primary',text:'この薬を削除する',onclick:(e)=>deleteMedicine(m,state.revision,e.currentTarget)})));
      }
    }
  }
}

function medRow(m, onclick) {
  const when = whenText(m);
  const ended=m.kind==='regular'&&!m.legacy&&makePlan(m).last.date<todayKey(new Date());
  return h('button', { type: 'button', class: 'med-card', onclick, 'aria-label': `${m.name}　${when}　直すときは押してください` },
    photoEl(m),
    h('div', { class: 'info' },
      h('div', { class: 'name', text: m.name }),
      h('div', { class: 'dose', text: m.doses?m.slots.map(s=>SLOT_LABEL[s]+(timingText(m,s)?'（'+timingText(m,s)+'）':'')+m.doses[s]+m.unit).join('・'):`${when}　${formatDose(m)}` }),
      h('p',{class:'small',text:period(m)}),
      m.stopDate?h('p',{class:'st-missed',text:stopText(m)+'予定'}):null,
      h('p',{class:'small',text:balance(m,state.intakes)}),
      ended?h('p',{class:'st-missed',text:'予定期間が終了しました。残薬と次の処方をご確認ください。'}):null,
      h('div', { class: 'state muted', text: '押すと内容を直せます' })));
}

async function resume(m,undo) {
  const rev=state.revision;
  const today=todayKey(new Date());
  if(!await confirmBox(undo?'中止を取り消して、中止前の予定に戻しますか？':'今日から元の期間内の予定を再開しますか？',
    [m.name,period(m),undo?stopText(m,true)+'の指定を外します。':'中止していた間の予定は戻しません。','元の終了予定日は変わりません。',
      nextDayNote(m,today)].filter(Boolean),'確認する'))return;
  try {
    await save(data=>{
      if(todayKey(new Date())!==today)throw Error('日付が変わりました。開き直してください。');
      if(undo)cancelStop(data,m.id);else resumeMedicine(data,m.id,today);
    },rev);
    toast('予定を更新しました');await refresh();
  }catch(e){await message(e);}
}
// 数日おきの薬で今日が飲まない日なら、次に飲む日を添える（飲む日は最初の開始日から数える）。
function nextDayNote(m,today) {
  if(m.kind!=='regular'||m.legacy||(m.intervalDays??1)<2)return null;
  const p=makePlan(m);
  if(today<p.first.date||today>p.last.date||dosingDay(p,today))return null;
  const next=nextDosingDate(p,today);
  return next?'今日は飲まない日です。次に飲む日は'+formatDateJa(next)+'です。':null;
}

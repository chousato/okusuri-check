// お薬リスト（設計書 3.5）。登録・修正・中止・中止の取り消し。
import { add } from '../ui.js';
import { makePlan, revise } from '../plan.js';
import { balance, period, message } from '../ui.js';
import { state, save, refresh, go } from '../app.js';
import { SLOT_LABEL, dateKey, todayKey } from '../rules.js';
import { h, confirmBox, toast, formatDose, formatDateJa, photoEl } from '../ui.js';

let showStopped = false;

export function renderMeds(main) {
  const today = todayKey(new Date());
  const active = state.meds.filter((m) => !m.stopDate || m.stopDate > today);
  const stopped = state.meds.filter((m) => m.stopDate && m.stopDate <= today);

  add(main, 
    h('h1', { text: 'お薬リスト' }),
    h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'primary', text: '📷 QRコードで登録', onclick: () => go('qrScan', { reset: true }) }),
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
          h('p', { class: 'muted', text: `${formatDateJa(m.stopDate, true)} に中止` }),
          h('button',{text:'中止を取り消す',onclick:()=>resume(m,true)}),
          h('button',{text:'今日から再開',onclick:()=>resume(m,false)})));
      }
    }
  }
}

function medRow(m, onclick) {
  const when = m.kind === 'prn' ? '必要なときに飲む（頓服）' : (m.slots || []).map((s) => SLOT_LABEL[s]).join('・');
  const ended=m.kind==='regular'&&!m.legacy&&makePlan(m).last.date<todayKey(new Date());
  return h('button', { type: 'button', class: 'med-card', onclick, 'aria-label': `${m.name}　${when}　直すときは押してください` },
    photoEl(m),
    h('div', { class: 'info' },
      h('div', { class: 'name', text: m.name }),
      h('div', { class: 'dose', text: m.doses?m.slots.map(s=>SLOT_LABEL[s]+m.doses[s]+m.unit).join('・'):`${when}　${formatDose(m)}` }),
      h('p',{class:'small',text:period(m)}),
      h('p',{class:'small',text:balance(m,state.intakes)}),
      ended?h('p',{class:'st-missed',text:'予定期間が終了しました。残薬と次の処方をご確認ください。'}):null,
      h('div', { class: 'state muted', text: '押すと内容を直せます' })));
}

async function resume(m,undo) {
  const rev=state.revision;
  const today=todayKey(new Date());
  if(!await confirmBox(undo?'中止した日から予定を復元しますか？':'今日から元の期間内の予定を再開しますか？',
    [m.name,period(m),'元の終了予定日は変わりません。'],'確認する'))return;
  try {
    await save(data=>{
      const {stopDate,...rest}=m;
      const start=undo?m.stopDate:today;
      data.medicines=data.medicines.map(v=>v.id===m.id?revise(m,rest,start):v);
    },rev);
    toast('予定を更新しました');await refresh();
  }catch(e){await message(e);}
}

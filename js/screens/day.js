import { add,h,confirmBox,formatDateJa,actualTime,formatDose,message,reviewMark } from '../ui.js';
import { state,go } from '../app.js';
import { SLOT_LABEL, dayItems, itemStatus, todayKey, prnMeds, addDays } from '../rules.js';
import { undoIntake,recordIntake,timingTag } from './today.js';

export function renderDay(main,{date}){
  const now=new Date(),today=todayKey(now);
  const future=date>today;
  const items=dayItems(state.meds,state.intakes,date);
  const prn=state.intakes.filter(i=>i.date===date&&!i.slot).sort((a,b)=>new Date(a.takenAt)-new Date(b.takenAt));
  const available=prnMeds(state.meds,date);
  add(main,h('button',{text:'◀ カレンダーに戻る',onclick:()=>go('calendar')}),
    h('h1',{text:formatDateJa(date,true)+(date===today?'（今日）':'')}));
  if(future)add(main,h('p',{class:'notice',text:'これからの予定です。まだ記録できません。'}));
  if(!items.length&&!prn.length)add(main,h('p',{text:'定時の予定と服薬記録はありません。'}));
  let last='';
  for(const item of items){
    const {med,slot}=item;
    if(slot!==last)add(main,h('h2',{text:SLOT_LABEL[slot]+'の薬'}));
    last=slot;
    const status=itemStatus(item,state.intakes,date,now,state.deadlines);
    const i=status.intake;
    add(main,h('div',{class:'detail-row'},h('div',{class:'info'},
      h('div',{class:'name'},med.name,timingTag(med,slot)),h('div',{class:'small',text:formatDose(med)}),
      med.note&&med.dose!=null?h('p',{class:'small',text:med.note}):null,
      h('span',{class:i?'st-taken':status.state==='missed'?'st-missed':'',
        text:i?'✓ 記録済み '+actualTime(i)+reviewMark(i):future?'これから':status.state==='missed'?'！ 未記録':'まだ'})),
      future?null:i?undo(i,med.name):recordButton(med,date,slot)));
  }
  if(prn.length||available.length)add(main,h('h2',{text:'頓服薬'}));
  for(const i of prn){
    const name=i.name||state.meds.find(m=>m.id===i.medicineId)?.name||'旧記録';
    add(main,h('div',{class:'detail-row'},h('span',{text:name+'　'+actualTime(i)+reviewMark(i)}),undo(i,name)));
  }
  if(!future)for(const m of available)add(main,h('div',{class:'card'},h('p',{text:m.name}),recordButton(m,date,null)));
}
function undo(i,name){return h('button',{class:'danger',text:'取り消す',onclick:()=>undoIntake(i,name)});}
function recordButton(m,date,slot) {
  const time=h('input',{type:'time','aria-label':m.name+'の服薬時刻'});
  const button=h('button',{class:'primary',text:slot?'飲んだ記録を追加':'頓服の記録を追加',onclick:async()=>{
    if(button.disabled)return;
    button.disabled=true;
    const rev=state.revision;
    try {
      const stamp=time.value;
      if(!stamp&&!slot)throw Error('頓服は服用した時刻を入れてください。');
      const day=stamp&&Number(stamp.slice(0,2))<3?addDays(date,1):date;
      const at=stamp?new Date(day+'T'+stamp):null;
      if(at && (at.getHours()!==Number(stamp.slice(0,2)) || at.getMinutes()!==Number(stamp.slice(3,5))))
        throw Error('この端末の時間帯では存在しない時刻です。日時を確認してください。');
      if(!await confirmBox('記録を追加しますか？',[m.name+'　'+(SLOT_LABEL[slot]||'頓服'),formatDateJa(date,true)+'の分',actualTime(at)],'追加する'))return;
      await recordIntake({id:m.id,date,slot,at},rev);
    }catch(e){await message(e);}finally{button.disabled=false;}
  }});
  return h('div',{class:'correction'},h('label',{},slot?'服用時刻（空欄なら時刻不明）':'服用時刻（必須）',time),
    h('p',{class:'small',text:'0時〜2時台は翌日の時刻です。'}),button);
}

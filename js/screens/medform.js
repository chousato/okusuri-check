import {state,save,go} from '../app.js';
import {add,h,confirmBox,message,toast,period,balance,alertBox,formBox,stopText,formatDateJa,datesText} from '../ui.js';
import {SLOTS,SLOT_LABEL,todayKey,dateKey,stoppedBy} from '../rules.js';
import {units,SCALE,makePlan,revise,validDate,inventory,stockNotice,MEAL_SLOTS,TIMINGS,TIMING_LABEL,dosingDates} from '../plan.js';
import {resizePhoto} from '../photo.js';
import {registerBatch,removeMedicine,stopMedicine,cancelStop} from '../records.js';

const field=(label,control)=>h('label',{class:'field'},h('span',{class:'lbl',text:label}),control);
const input=(type,value,attrs={})=>h('input',{type,value:value??'',...attrs});
const num=(v,integer=false)=>input('number',v,{step:integer?'1':'any',min:integer?'1':'0',inputmode:integer?'numeric':'decimal'});
function readNumber(el,integer=false) {
  if(el.validity.badInput) throw Error('数値の入力を確認してください。');
  if(!el.value) return null;
  if(integer) {
    const n=Number(el.value);
    if(!Number.isSafeInteger(n)||n<=0||n>3660) throw Error('日数・回数は1〜3660の整数で入力してください。');
    return n;
  }
  return units(el.value)/SCALE;
}

export function startPicker(date=todayKey(new Date()),slot='') {
  const day=input('date',date);
  const buttons=SLOTS.map(s=>input('radio',s,{name:'start-'+seq,checked:s===slot}));
  seq++;
  const setDate=n=>{const t=new Date(todayKey(new Date())+'T12:00:00');t.setDate(t.getDate()+n);day.value=dateKey(t);day.dispatchEvent(new Event('input',{bubbles:true}));};
  const el=h('div',{class:'start-picker'},field('開始日',day),
    h('div',{class:'btn-row start-quick'},h('button',{text:'今日',onclick:()=>setDate(0)}),h('button',{text:'明日',onclick:()=>setDate(1)})),
    h('div',{class:'choice-row'},buttons.map((b,i)=>h('label',{class:'choice'},b,SLOT_LABEL[SLOTS[i]]))));
  return {el, buttons, read:()=>({date:day.value,slot:buttons.find(b=>b.checked)?.value||''})};
}

let seq=0;
export function medForm(initial={},common=null) {
  const id=++seq;
  const name=input('text',initial.name,{autocomplete:'off',maxlength:160});
  const kind=h('select',{},['regular','prn'].map(k=>h('option',{value:k,text:k==='prn'?'必要なときだけ（頓服）':'毎日、決まった時間',selected:k===initial.kind})));
  const checks=SLOTS.map(s=>input('checkbox',s,{checked:initial.slots?.includes(s)}));
  const unitOptions=[...new Set(['','錠','カプセル','包','g','mg','mL','滴','枚','個','本','回分',initial.unit].filter(v=>v!=null))];
  const unit=h('select',{},unitOptions.map(u=>h('option',{text:u||'単位を選択',value:u,selected:u===(initial.unit??'錠')})));
  const varying=input('checkbox','1',{checked:!!initial.doses});
  const amounts=SLOTS.map(s=>num(initial.doses?.[s]));
  const perSlot=h('div',{},amounts.map((a,i)=>field(SLOT_LABEL[SLOTS[i]]+'の量',a)));
  const dose=num(initial.dose);
  const doseBox=field('1回の量',dose);
  const days=num(initial.days,true),total=num(initial.total);
  // 飲む間隔。よく使う間隔は選ぶだけ、それ以外は「その他」で日数を入れる。
  const k0=initial.intervalDays??1;
  const preset=[1,2,3,7].includes(k0);
  const intervalSel=h('select',{},[['1','毎日'],['2','1日おき（2日ごと）'],['3','3日ごと'],['7','週に1回（7日ごと）'],['other','その他（〇日ごと）']]
    .map(([v,t])=>h('option',{value:v,text:t,selected:v===(preset?String(k0):'other')})));
  const intervalNum=input('number',preset?'':k0,{step:'1',min:'2',max:'30',inputmode:'numeric'});
  const intervalOther=field('何日ごとに飲みますか（2〜30）',intervalNum);
  const daysBox=field('処方日数（日）',days);
  function readInterval(){
    if(intervalSel.value!=='other')return Number(intervalSel.value);
    const n=Number(intervalNum.value);
    if(intervalNum.validity.badInput||!intervalNum.value||!Number.isInteger(n)||n<2||n>30)throw Error('何日ごとに飲むかを2〜30の整数で入れてください。');
    return n;
  }
  const limit=num(initial.maxPerDay,true),interval=num(initial.minIntervalHours);
  const note=h('textarea',{rows:2,maxlength:3000});
  note.value=initial.note||'';
  const own=input('checkbox','1',{checked:initial.individual});
  const start=startPicker(initial.startDate||todayKey(new Date()),initial.startSlot||'');
  // 食事との関係。朝・昼・晩にだけ付ける（寝る前には付けない）。
  const mealOptions=selected=>['',...['before','justBefore','after','justAfter','between']].map(t=>
    h('option',{value:t,text:t?TIMING_LABEL[t]:'指定なし',selected:t===(selected||'')}));
  const firstTimings=MEAL_SLOTS.filter(s=>initial.slots?.includes(s)).map(s=>initial.timings?.[s]||'');
  const uniform=new Set(firstTimings).size<=1;
  const mealAll=h('select',{},mealOptions(uniform?firstTimings[0]:''));
  const mealEach=input('checkbox','1',{checked:!uniform});
  const mealSelects=MEAL_SLOTS.map(s=>h('select',{},mealOptions(initial.timings?.[s])));
  const mealPerSlot=h('div',{},mealSelects.map((sel,i)=>field(SLOT_LABEL[MEAL_SLOTS[i]]+'の食事との関係',sel)));
  const mealAllBox=field('食事との関係',mealAll);
  const meal=h('div',{class:'meal-timing'},mealAllBox,
    h('label',{class:'choice'},mealEach,'時間帯ごとに変える'),mealPerSlot);
  const reg=h('div',{},h('p',{class:'lbl',text:'飲む時間'}),
    h('div',{class:'choice-row'},checks.map((b,i)=>h('label',{class:'choice'},b,SLOT_LABEL[SLOTS[i]]))),meal,
    initial.legacy?h('p',{class:'small notice',text:'旧版から移した薬です。処方日数か総量を入れると予定の期間を計算します。空欄のままなら「期間未確認」のまま保存します。'}):null,
    field('飲む間隔',intervalSel),intervalOther,
    daysBox,h('label',{class:'choice'},varying,'時間帯ごとに量が違う'),perSlot);
  const prn=h('div',{},field('1日の上限回数（任意）',limit),field('間隔（時間・任意）',interval),
    h('p',{class:'small',text:'未設定の条件は確認できません。処方された総回数と1日の上限は別です。'}));
  const preview=h('p',{class:'notice plan-preview'});
  let photo=initial.photo||null,pending=false;
  const photoBox=h('div');
  const file=input('file','',{accept:'image/jpeg,image/png',capture:'environment',hidden:true});
  function draw(){
    photoBox.replaceChildren();
    add(photoBox,photo?h('img',{class:'photo-preview',src:photo,alt:'薬の写真'}):null,
      h('button',{type:'button',text:pending?'写真を処理中…':'写真を撮る',disabled:pending,onclick:()=>file.click()}),
      photo?h('button',{type:'button',text:'写真を消す',disabled:pending,onclick:()=>{photo=null;draw();}}):null);
  }
  file.onchange=async()=>{
    const f=file.files?.[0];if(!f)return;
    pending=true;draw();
    try{photo=await resizePhoto(f);}catch(e){await message(e);}
    finally{pending=false;file.value='';draw();update();}
  };
  draw();
  const el=h('div',{class:'med-form'},
    field('薬の名前',name),field('飲み方',kind),reg,prn,
    h('div',{class:'inline'},doseBox,field('単位',unit)),field('処方された総量（日数から自動計算可）',total),
    common?h('label',{class:'choice'},own,'この薬だけ開始を変更'):null,start.el,
    field('メモ・用法の補足',note),photoBox,file,preview);
  function value(){
    const regular=kind.value==='regular';
    // 旧版から移した薬は、日数と総量が空欄なら「期間未確認」のまま名前・量・写真などを直せる
    const legacy=!!initial.legacy&&!days.value&&!total.value&&!(regular&&varying.checked);
    const base=common?.read()||start.read();
    const individual=!!common && own.checked;
    const first=individual?start.read():base;
    if(pending)throw Error('写真の処理を待ってください。');
    if(!name.value.trim())throw Error('薬の名前を入れてください。');
    if(!validDate(base.date)||!validDate(first.date))throw Error('開始日を確認してください。');
    if(regular&&!first.slot&&!legacy)throw Error('開始時間帯を選択してください。');
    if(!unit.value)throw Error('単位を選んでください。');
    const slots=regular?checks.filter(c=>c.checked).map(c=>c.value):[];
    if(regular&&!slots.length)throw Error('飲む時間を選んでください。');
    const every=regular?readInterval():1;
    if(every>=2&&legacy)throw Error('数日おきの薬は、飲む日の数か総量を入れてください。');
    const custom=regular&&varying.checked;
    const doses=custom?Object.fromEntries(slots.map(s=>[s,readNumber(amounts[SLOTS.indexOf(s)])])):null;
    const amount=custom?doses[slots[0]]:readNumber(dose);
    if((!amount&&!legacy) || amount>=1000000 || (doses&&Object.values(doses).some(v=>!v)))throw Error('各回の量を確認してください。');
    const v={name:name.value.trim(),kind:kind.value,slots,dose:amount,unit:unit.value,days:regular?readNumber(days,true):null,
      total:readNumber(total),maxPerDay:regular?null:readNumber(limit,true),minIntervalHours:regular?null:readNumber(interval),
      source:initial.source||'manual',startDate:first.date,startSlot:first.slot||'morning',individual,
      commonDate:base.date,commonSlot:base.slot||'morning',note:note.value.trim(),photo};
    for(const key of ['pharmacy','dispensedDate','rpNo','quantity','quantityUnit','batchId']) if(initial[key]!=null)v[key]=initial[key];
    if(doses)v.doses=doses;
    if(every>=2)v.intervalDays=every;
    if(regular){
      // 「指定なし」だけなら項目自体を持たない。
      const timings={};
      for(const [i,s] of MEAL_SLOTS.entries()){
        const t=mealEach.checked?mealSelects[i].value:mealAll.value;
        if(slots.includes(s)&&TIMINGS.includes(t))timings[s]=t;
      }
      if(Object.keys(timings).length)v.timings=timings;
    }
    if(doses && Object.values(doses).some(n=>n>=1000000))throw Error('各回の量を確認してください。');
    if(legacy)Object.assign(v,{legacy:true,days:null,total:null});
    else if(regular)v.total=makePlan(v).total;
    else if(v.total!=null && units(v.total)%units(amount))throw Error('頓服の総量と1回量が合いません。');
    return v;
  }
  function update(){
    const regular=kind.value==='regular';
    reg.hidden=!regular;prn.hidden=regular;
    doseBox.hidden=regular&&varying.checked;
    perSlot.hidden=!varying.checked;
    amounts.forEach((a,i)=>a.parentElement.hidden=!checks[i].checked);
    const mealChosen=MEAL_SLOTS.filter(s=>checks[SLOTS.indexOf(s)].checked);
    meal.hidden=!regular||!mealChosen.length;
    mealAllBox.hidden=mealEach.checked;
    mealPerSlot.hidden=!mealEach.checked;
    mealSelects.forEach((sel,i)=>sel.parentElement.hidden=!mealChosen.includes(MEAL_SLOTS[i]));
    start.el.hidden=!!common&&!own.checked;
    start.el.querySelector('.choice-row').hidden=!regular;
    // 数日おきの薬は「飲む日の数」を入れ、開始は飲む時間帯の中から選ぶ。
    intervalOther.hidden=intervalSel.value!=='other';
    let every=1;
    try{every=readInterval();}catch{every=intervalSel.value==='other'?2:1;}
    const wide=regular&&every>=2;
    daysBox.querySelector('.lbl').textContent=wide?'飲む日の数（日）':'処方日数（日）';
    start.buttons.forEach((b,i)=>{
      const hide=wide&&!checks[i].checked;
      b.parentElement.hidden=hide;
      if(hide&&b.checked)b.checked=false;
    });
    try{
      const v=value();
      const lines=[period(v)];
      if(v.intervalDays>=2){
        const p=makePlan(v);
        lines.push('飲んだ日から次に飲む日まで '+v.intervalDays+'日','飲む日：'+datesText(dosingDates(p,3))+(dosingDates(p,4).length>3?' …':''));
      }
      preview.replaceChildren();
      add(preview,lines.map((l,i)=>i?[h('br'),l]:l));
      preview.classList.remove('red');
    }
    catch(e){preview.textContent=e.message;preview.classList.add('red');}
  }
  el.addEventListener('input',update);
  el.addEventListener('change',update);update();
  return {el,read:value,update,id};
}

export async function confirmDuplicates(values) {
  const norm=s=>s.normalize('NFKC').replace(/\s/g,'').toLowerCase();
  const duplicates=[];
  const prior=state.meds.filter(m=>!stoppedBy(m,todayKey(new Date())));
  for (const m of values) {
    const matches=prior.filter(p=>norm(p.name)===norm(m.name));
    for (const p of matches) duplicates.push(m.name+'　'+period(p)+'　'+balance(p,state.intakes)+' ／ 今回 '+period(m));
    prior.push(m);
  }
  return !duplicates.length || confirmBox('同じ名前の薬があります',[
    ...duplicates,'重複期間や残薬を確認してください。別の処方として追加しますか？'
  ],'別の処方として追加','danger');
}

export function renderMedEdit(main,{id}={}) {
  const old=state.meds.find(m=>m.id===id);
  const revision=state.revision;
  const today=todayKey(new Date());
  const form=medForm(old||{});
  const submit=h('button',{class:'wide primary',text:old?'変更内容を保存する':'登録する',onclick:async()=>{
    if(submit.disabled)return;
    submit.disabled=true;
    try{
      const value=form.read();
      // 飲む間隔を変えるときは、飲む日の数え方が変わるので今日以降の新しい開始日から数え直す。
      if(old && (old.intervalDays??1)!==(value.intervalDays??1) && (value.startDate===old.startDate || value.startDate<today))
        throw Error('飲む間隔を変えるときは、今日以降の新しい開始日を選んでください。');
      if(!old && !await confirmDuplicates([value]))return;
      if(old){
        // 保存後と同じ形（履歴付き）で残量を確かめ、開始日の変更による数え直しを反映する。
        const next=revise(old,value,today);
        const stock=inventory(next,state.intakes,next.dose);
        const lines=[value.name,period(value),'昨日までの予定と記録済みの実績は保持します。'];
        if(old.stopDate)lines.push(stopText(old,true)+'の指定は、そのまま残ります。');
        if(stock.status!=='ok' && (next.total!=null || old.total!=null))
          lines.push('要確認　'+stockNotice(next,stock)+'。これまでの記録と変更後の処方を照合してください。');
        if(!await confirmBox('今日からの予定を変更しますか？',lines,'変更する'))return;
      }
      await save(data=>{
        if(todayKey(new Date())!==today)throw Error('日付が変わりました。開き直してください。');
        if(old) data.medicines=data.medicines.map(m=>m.id===id?revise(m,value,today):m);
        else registerBatch(data,[value]);
      },revision);
      toast('保存しました');await go('meds');
    }catch(e){await message(e);}finally{submit.disabled=false;}
  }});
  add(main,h('h1',{text:old?'お薬の内容を直す':'手で入力して登録'}),form.el,submit);
  // 新規登録の画面には中止・削除を出さない。
  if(old){
    const planned=old.stopDate&&!stoppedBy(old,today);
    if(planned)add(main,h('div',{class:'notice'},h('p',{text:stopText(old,true)+'予定です。'}),
      h('button',{class:'wide',text:'中止予定を取り消す',onclick:()=>undoStop(old,revision)})));
    const stopButton=h('button',{class:'wide stop',text:planned?'中止する日時を変更する':'この薬を中止する',
      onclick:()=>stopFlow(old,revision,stopButton)});
    const deleteButton=h('button',{class:'wide danger primary',text:'この薬を削除する',
      onclick:()=>deleteMedicine(old,revision,deleteButton)});
    add(main,stopButton,deleteButton);
  }
  add(main,h('button',{class:'wide',text:'保存せず戻る',onclick:()=>go('meds')}));
}

// 中止日時の指定画面。定時薬は日付と時間帯、頓服は日付だけを選ぶ。
export function askStop(m) {
  const today=todayKey(new Date());
  const regular=m.kind==='regular';
  const day=input('date',m.stopDate||today,{'aria-label':'中止する日'});
  const shift=n=>{const t=new Date(todayKey(new Date())+'T12:00:00');t.setDate(t.getDate()+n);day.value=dateKey(t);};
  const group='stop-'+(++seq);
  const radios=SLOTS.map(s=>input('radio',s,{name:group,checked:s===(m.stopSlot||'morning')}));
  const error=h('p',{class:'red',role:'alert'});
  return formBox(close=>h('div',{class:'dialog info stop-dialog',role:'dialog','aria-modal':'true','aria-labelledby':'dlg-title'},
    h('p',{class:'dlg-title',id:'dlg-title',tabindex:'-1',text:'いつから中止しますか？'}),
    h('p',{class:'dlg-line strong',text:'薬名：'+m.name}),
    field('中止する日',day),
    h('div',{class:'btn-row stop-quick'},
      h('button',{type:'button',text:'昨日',onclick:()=>shift(-1)}),
      h('button',{type:'button',text:'今日',onclick:()=>shift(0)}),
      h('button',{type:'button',text:'明日',onclick:()=>shift(1)})),
    regular?h('div',{},h('p',{class:'lbl',text:'中止する時間帯'}),
      h('div',{class:'choice-row'},radios.map((r,i)=>h('label',{class:'choice'},r,SLOT_LABEL[SLOTS[i]]+'から')))):null,
    h('p',{class:'dlg-note',text:'これまでに記録した服薬実績は削除されません。'+(regular?'指定した時間帯から後の予定がなくなります。':'指定した日から後は記録の対象から外れます。')}),
    error,
    h('div',{class:'btn-row'},
      h('button',{type:'button','data-cancel':true,text:'やめる',onclick:()=>close(false)}),
      h('button',{type:'button',class:'stop primary',text:'中止する',onclick:()=>{
        if(!validDate(day.value)){error.textContent='中止する日を正しく入れてください。';return;}
        close({date:day.value,slot:regular?radios.find(r=>r.checked)?.value||'morning':null});
      }}))));
}

let busy=false; // 中止・削除の連打で二重に処理しない
async function stopFlow(m,revision,button) {
  if(busy)return;
  busy=true;if(button)button.disabled=true;
  try{
    const pick=await askStop(m);
    if(!pick)return;
    await save(data=>stopMedicine(data,m.id,pick.date,pick.slot),revision);
    toast(pick.date>todayKey(new Date())?'中止を予定しました':'中止しました');await go('meds');
  }catch(e){await message(e);}finally{busy=false;if(button)button.disabled=false;}
}
async function undoStop(m,revision) {
  if(busy)return;
  busy=true;
  try{
    if(!await confirmBox('中止予定を取り消しますか？',[m.name,stopText(m,true)+'の予定を取り消します。','元の処方期間のまま予定を続けます。'],'取り消す'))return;
    await save(data=>cancelStop(data,m.id),revision);
    toast('中止予定を取り消しました');await go('meds');
  }catch(e){await message(e);}finally{busy=false;}
}

// 完全削除。確認は1回だけで、初めは「やめる」を選んだ状態にする。
export async function deleteMedicine(m,revision,button) {
  if(busy)return;
  busy=true;if(button)button.disabled=true;
  try{
    const count=state.intakes.filter(i=>i.medicineId===m.id).length;
    const created=m.createdAt&&Number.isFinite(Date.parse(m.createdAt))?formatDateJa(dateKey(new Date(m.createdAt)),true):null;
    const ok=await alertBox({kind:'warn',title:'この薬を削除しますか？',lines:[
      {text:'薬名：'+m.name,strong:true},created?'登録日：'+created:null,'服薬記録：'+count+'件',
      'この薬の予定、写真、これまでの服薬記録がすべて削除されます。',{text:'この操作は取り消せません。',strong:true}].filter(Boolean),
      buttons:[{label:'やめる',value:false},{label:'削除する',value:true,class:'danger primary'}],focusCancel:true});
    if(!ok)return;
    await save(data=>removeMedicine(data,m.id),revision);
    toast('削除しました');await go('meds');
  }catch(e){await message(e);}finally{busy=false;if(button)button.disabled=false;}
}

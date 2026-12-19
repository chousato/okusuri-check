// QR コードでの登録（設計書 3.4）：撮影 → 読み取り → 確認画面 → 登録
import { add } from '../ui.js';
import { registerBatch } from '../records.js';
import { state, save, go, refresh, currentScreen } from '../app.js';
import { QrCollector, readQrFromImage } from '../qr.js';
import { parseJahis, toCandidates } from '../jahis.js';
import { SLOT_LABEL, dateKey, todayKey, stoppedBy } from '../rules.js';
import { h, alertBox, toast, formatDateJa, period, message, confirmBox } from '../ui.js';
import { medForm, startPicker, confirmDuplicates } from './medform.js';
import { LOW_CONFIDENCE } from '../receipt.js';

let reading=false;
let collector = new QrCollector();
let lastMessage = null; // { kind: 'ok'|'warn', text }

export function renderQrScan(main, params = {}) {
  if (params.reset) { reading=false;collector = new QrCollector(); lastMessage = null; }

  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const gallery = h('input', { type: 'file', accept: 'image/*', hidden: true });
  for (const input of [camera, gallery]) {
    input.addEventListener('change', () => {
      const f = input.files && input.files[0];
      input.value = '';
      if (f) handlePhoto(f, status);
    });
  }
  const status = h('div', { role: 'status' });

  add(main, 
    h('h1', { text: 'QRコードで登録' }),
    h('div', { class: 'notice' },
      h('p', { text: 'お薬手帳シールや明細書に印刷された QRコードを撮影してください。' }),
      h('p', { class: 'small', text: 'QRコードが2つ以上あるときは、全部が写るように撮るか、1つずつ続けて撮ってください。写真は端末の外には送りません。' })),
    h('button', { type: 'button', class: 'primary wide', text: '📷 QRコードを撮影する', onclick: () => camera.click() }),
    h('button', { type: 'button', class: 'wide', text: '🖼️ 撮ってある写真から選ぶ', onclick: () => gallery.click() }),
    camera, gallery, status,
  );
  drawStatus(status);
}

function drawStatus(status) {
  const pend = collector.pending();
  const n = collector.complete.length;
  status.replaceChildren(...[
    lastMessage ? h('div', { class: `notice ${lastMessage.kind === 'warn' ? 'red' : ''}` }, h('p', { text: lastMessage.text })) : null,
    lastMessage?.noQr ? h('button', { type: 'button', class: 'wide', text: '📄 明細の文字を読み取って登録', onclick: () => go('ocrScan', { reset: true }) }) : null,
    pend.length?h('button',{text:'未完成の分だけ読み直す',onclick:()=>{collector.clearPending();lastMessage=null;drawStatus(status);}}):null,
    pend.map((p) => h('div', { class: 'notice' }, h('p', { text: `${p.total}枚に分かれたQRコードのうち、${p.have}枚を読みました。残りも撮影してください。` }))),
    n ? h('p', { text: `読み取り済み：${n}件` }) : null,
    h('button', {
      type: 'button', class: 'primary wide', text: '読み取った内容を確認する',
      disabled: n === 0 || pend.length > 0,
      onclick: () => go('qrConfirm'),
    }),
    h('button', { type: 'button', class: 'wide', text: 'やめて戻る', onclick: () => { collector = new QrCollector(); lastMessage = null; go('meds'); } }),
  ].flat().filter(Boolean)); // replaceChildren は空欄や入れ子を受け付けないので整える
}

async function handlePhoto(file, status) {
  if(reading)return;
  reading=true;
  const session=collector;
  status.replaceChildren(h('p', { class:'notice',text:'読み取っています…' }));
  let symbols,outcomes;
  try{
    symbols=await readQrFromImage(file);
    if(session!==collector||currentScreen()!=='qrScan'||!status.isConnected)return;
    outcomes=symbols.map(s=>collector.addSymbol(s));
  }catch(e){
    if(session!==collector)return;
    lastMessage={kind:'warn',text:e.message||'写真を読み取れませんでした。'};
    drawStatus(status);
    return;
  }finally{if(session===collector)reading=false;}
  if (symbols.length === 0) {
    lastMessage = { kind: 'warn', noQr: true, text: 'QRコードが見つかりませんでした。明るい場所で、QRコードが大きくはっきり写るように撮ってください。QRコードがない明細は、文字を読み取って登録できます。' };
  } else if (outcomes.every((o) => o === 'not-jahis')) {
    lastMessage = { kind: 'warn', text: 'お薬手帳のQRコードではないようです。薬局でもらったシールや明細書のQRコードを撮影してください。' };
  } else if (outcomes.includes('complete')) {
    lastMessage = { kind: 'ok', text: 'QRコードを読み取りました。ほかにもあれば続けて撮影してください。' };
  } else if (outcomes.every((o) => o === 'duplicate')) {
    lastMessage = { kind: 'ok', text: 'このQRコードは読み取り済みです。' };
  } else {
    lastMessage = { kind: 'ok', text: '一部を読み取りました。' };
  }
  drawStatus(status);
}

// ---- 確認画面（F-02：必ず確認してから登録） ----
export function clearScan() {collector=new QrCollector();lastMessage=null;reading=false;}

export function renderQrConfirm(main) {
  const today=todayKey(new Date());
  let candidates;
  try {
    candidates=collector.complete.flatMap(t=>toCandidates(parseJahis(t),today));
    if(!candidates.length)throw Error('登録できる薬がありません。');
  }catch(e){
    add(main,h('p',{class:'notice red',text:e.message}),h('button',{text:'撮り直す',onclick:()=>go('qrScan',{reset:true})}));
    return;
  }
  renderConfirm(main,{candidates,screen:'qrConfirm',many:collector.complete.length>1,
    back:{text:'読み取りに戻る',onclick:()=>go('qrScan')},done:clearScan});
}

/**
 * 確認画面（QRコード・明細の写真で共通）。candidates は toCandidates の形。
 * ocr のときは、それぞれの薬の上に読み取った元の行を表示する（不確かな行は赤）。
 */
export function renderConfirm(main,{candidates,screen,many=false,back,done,ocr=false}) {
  const today=todayKey(new Date()),revision=state.revision;
  const common=startPicker(today);
  const summary=h('div',{class:'summary'});
  const errors=h('p',{class:'error-text',role:'alert'});
  const sameDay=new Set(candidates.map(c=>c.dispensedDate)).size===1;
  const multiple=many||!sameDay||candidates.some(c=>c.blockIndex>0);
  const known=new Set(state.meds.filter(m=>!stoppedBy(m,todayKey(new Date()))).map(m=>m.name));
  const rows=candidates.map(c=>{
    const duplicated=known.has(c.name);
    known.add(c.name);
    const include=h('input',{type:'checkbox',disabled:!!c.unsupported,checked:!!c.include&&!duplicated&&!c.needsReview&&!multiple&&!c.unsupported});
    const form=medForm(c,common);
    const details=h('details',{},h('summary',{text:'内容を確認・変更する'}),form.el);
    const warning=[...c.reviewReasons];
    if(duplicated)warning.push('同名の薬があります。残薬と期間を確認してください。');
    if(c.unsupported)warning.push('この用法は自動登録に対応していません。');
    const card=h('section',{class:'card'},
      ocr?ocrLines(c):null,
      h('label',{class:'choice'},include,'登録する　'+c.name),
      h('p',{class:'small',text:[c.dispensedDate?'調剤日 '+formatDateJa(c.dispensedDate,true):'調剤日不明',c.pharmacy,c.note].filter(Boolean).join(' ／ ')}),
      h('p',{text:(ocr?'読み取り':'QR')+(c.unsupported?'記載量 ':c.kind==='prn'?'の1回量 ':'の1日量 ')+(c.qrAmount||'不明')+c.unit+'　'+(c.quantity||'')+(c.quantityUnit||'')}),
      warning.map(text=>h('p',{class:'notice red',text})),details);
    include.addEventListener('change',()=>{if(include.checked&&c.needsReview)details.open=true;update();});
    form.el.addEventListener('input',update);
    return {include,form,card,details,c};
  });
  function update(){
    summary.replaceChildren();
    const selected=rows.filter(r=>r.include.checked);
    add(summary,h('h2',{text:'登録予定 '+selected.length+'件 ／ 対象外・保留 '+(rows.length-selected.length)+'件'}));
    for(const r of rows) {
      r.form.update();
      if(!r.include.checked)continue;
      try{
        const m=r.form.read();
        const labels=m.slots.map(s=>SLOT_LABEL[s]+(m.doses?.[s]??m.dose)+m.unit).join('・');
        add(summary,h('p',{text:m.name+'　'+(labels||'頓服 '+m.dose+m.unit)+'　'+period(m)}));
      }catch(e){add(summary,h('p',{class:'error-text',text:r.c.name+'　'+e.message}));}
    }
  }
  common.el.addEventListener('input',update);
  const button=h('button',{class:'primary wide',text:'まとめてカレンダーに登録',onclick:async()=>{
    if(button.disabled)return;
    button.disabled=true;
    try{
      const selected=rows.filter(r=>r.include.checked);
      if(!selected.length)throw Error('登録する薬に印を付けてください。');
      const values=selected.map(r=>{
        try{return r.form.read();}catch(e){r.details.open=true;r.card.scrollIntoView();throw Error(r.c.name+'　'+e.message);}
      });
      if(values.some(m=>m.kind==='regular')&&!common.read().slot)throw Error('共通の開始時間帯を選んでください。');
      if(!await confirmDuplicates(values))return;
      if(!await confirmBox('ご本人の今回のお薬ですか？',[
        ...values.map(m=>m.name+'　'+(m.kind==='prn'?'1回 '+m.dose+m.unit:m.slots.map(s=>SLOT_LABEL[s]+(m.doses?.[s]??m.dose)+m.unit).join('・'))+'　'+period(m)),
        '保留・対象外 '+(rows.length-values.length)+'件は登録されません。処方内容と照合してください。'
      ],'確認して登録'))return;
      if(currentScreen()!==screen)return;
      await save(data=>registerBatch(data,values),revision);
      done();await go('meds');toast(values.length+'件を登録しました');
    }catch(e){errors.textContent=e.message;await message(e);}finally{button.disabled=false;}
  }});
  add(main,h('h1',{text:'今回のお薬は、いつから始めますか？'}),
    h('p',{text:'最初の日と時間帯を一度選ぶと、それぞれの予定が決まります。'}),common.el,
    h('p',{class:'small',text:'朝・昼・晩・寝る前の順で、選んだ時点以降の予定を作ります。'}),
    multiple?h('p',{class:'notice red',text:'複数のデータがあります。ご本人の今回分だけを選択してください。'}):null,
    summary,h('p',{class:'small',text:'薬の名前と量、飲み方を確認してください。変更がある薬だけ開いてください。'}),
    rows.map(r=>r.card),errors,button,h('button',{class:'wide',...back}));
  update();
}

function ocrLines(c) {
  return h('div',{class:'ocr-lines'},
    h('p',{class:'small',text:'写真から読み取った文字'}),
    (c.ocrLines||[]).map(l=>h('p',{class:'ocr-line'+(l.confidence!=null&&l.confidence<LOW_CONFIDENCE?' low':''),
      text:l.text+(l.confidence!=null&&l.confidence<LOW_CONFIDENCE?'　（不確か）':'')})));
}

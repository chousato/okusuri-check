// 設定（設計書 3.6）：締め時刻、控えの書き出し・読み込み、使い方
import { add } from '../ui.js';
import * as db from '../db.js';
import { seal,verify,MAX_BYTES,checkSize } from '../integrity.js';
import { reviewIssues } from '../backup.js';
import { state, save, refresh, go, checkFile } from '../app.js';
import { SLOTS, SLOT_LABEL, DEFAULT_DEADLINES, dateKey, todayKey, stoppedBy } from '../rules.js';
import { h, alertBox, confirmBox, toast, message } from '../ui.js';
import { fileState } from '../filestore.js';

const LAST_AT='okusuri-v203-confirmed-at';
const REMIND_DAYS=14;
// iPhone・iPad（iPadOS はパソコン表示を名乗るため、触れる画面かどうかでも見分ける）
const IS_IOS=/iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);

/** スマホ・タブレットで、控えを14日以上保存していないか（パソコンのファイル保存中は自動控えがあるので出さない） */
export function backupDue(now=new Date()) {
  if (fileState.mode || !state.meds.length) return false;
  let at=null;
  try{at=Date.parse(localStorage.getItem(LAST_AT));}catch{}
  return !(at>now.getTime()-REMIND_DAYS*864e5);
}

function timeOptions(selected) {
  const out = [];
  for (let m = 5 * 60; m <= 24 * 60; m += 30) {
    const v = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    out.push(h('option', { value: v, text: v === '24:00' ? '24:00（その日のうち）' : v, selected: v === selected }));
  }
  return out;
}

export function renderSettings(main) {
  const revision=state.revision;
  const hasBed=state.meds.some(m=>!stoppedBy(m,todayKey(new Date()))&&m.slots?.includes('bedtime'));
  const selects = Object.fromEntries(SLOTS.map((s) => [s, h('select', { 'aria-label': `${SLOT_LABEL[s]}の締め時刻` }, timeOptions(state.deadlines[s]))]));
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (f) importBackup(f,revision).catch(message);
  });

  add(main, 
    h('h1',{text:'設定'}),
    h('p',{class:'small',text:'お薬チェック　修正版 v2.1.1'}),
    h('p',{class:'notice',text:state.offline?'圏外での利用準備ができています。':'圏外の準備を確認できません。通信できる場所で開き直してください。'}),
    state.persistent?null:h('p',{class:'notice',text:'記録の長期保存が保証されていません。控えを保存してください。'}),

    h('h2', { text: '飲み忘れを知らせる時刻' }),
    h('p', { class: 'small', text: 'この時刻を過ぎてもチェックがない薬を「飲み忘れ」としてお知らせします。' }),
    SLOTS.filter(s=>s!=='bedtime'||hasBed).map((s) => h('label', { class: 'field' }, h('span', { class: 'lbl', text: SLOT_LABEL[s] }), selects[s])),
    h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'primary', text: '時刻を保存', onclick: saveDeadlines }),
      h('button', { type: 'button', text: '初めの時刻に戻す', onclick: resetDeadlines })),

    h('h2', { text: '記録の控え' }),
    h('p',{class:'small',text:'使用量 '+(state.bytes<10486?'0.01 MB未満':(state.bytes/1048576).toFixed(2)+' MB')+' ／ 64 MB（残り '+Math.max(0,(MAX_BYTES-state.bytes)/1048576).toFixed(2)+' MB）'}),
    h('progress',{max:MAX_BYTES,value:state.bytes,'aria-label':'記録の使用量'}),
    fileState.mode?h('div', { class: 'notice' },
      h('p',{class:'small',id:'file-detail',text:document.getElementById('status').textContent+'　'+fileState.path}),
      h('button',{type:'button',text:'再同期',onclick:()=>checkFile(true).catch(message)}),
      h('p', { class: 'small', text: '同じフォルダの「自動控え」に、記録を保存した日ごとに最大30日分の控えを残します。競合時の退避は別に残ります。前の日の状態に戻すときは、その控えを下の「控えを読み込む」で選びます。' }))
    :h('div', { class: 'notice' },
      h('p', { text: '記録はこの端末の中だけにあります。端末の故障や買い替えに備えて、2週間に1回くらい控えを書き出してください。' }),
      h('p', { class: 'small', text: IS_IOS?'控えは「ファイル」アプリの「お薬チェック」フォルダに保存してください（書き出すときに選べます）。'
        :'控えは「ダウンロード」フォルダに保存されます。' }),
      h('p', { class: 'small', text: 'ブラウザの「履歴やデータの消去」をすると、記録も消えてしまいます。' })),
    h('button', { type: 'button', class: 'primary wide', text: '控えを書き出す', onclick: () => exportBackup().catch(message) }),
    h('button', { type: 'button', class: 'wide', text: '控えを読み込む（記録を置き換えます）', onclick: () => fileInput.click() }),
    fileInput,

    h('p',{class:'small',text:'旧版から移すときは、旧版の控えを読み込みます。旧版の記録は変更されません。'}),
    h('p',{class:'small',text:'控えには薬と写真が含まれ、暗号化されません。端末内の安全な場所に保存し、ファイルがあることを確認してください。'}),
    h('p',{class:'small',text:'前回の保存確認　'+(lastExport()||'未確認')}),
    h('h2', { text: '使い方' }),
    h('div', { class: 'card' },
      h('h3', { text: 'ホーム画面に置く' }),
      h('p', { text: 'iPhone・iPad：Safari で開き、下の「共有」ボタン →「ホーム画面に追加」。' }),
      h('p', { text: 'Android：Chrome で開き、右上の「︙」→「ホーム画面に追加」または「アプリをインストール」。' }),
      h('h3', { text: '飲む時間を音で知らせたいとき' }),
      h('p', { text: 'このアプリは、閉じているときには知らせません。端末の「時計」アプリで、飲む時間にアラームを合わせてください。アラームが鳴ったらこのアプリを開いて、飲んだ薬を押します。' }),
      h('h3', { text: '飲み忘れ・飲みすぎに気づいたら' }),
      h('p', { text: '飲むかどうかは、自分で判断せず、医師・薬剤師に相談してください。' })),
  );

  async function saveDeadlines() {
    const value = Object.fromEntries(SLOTS.map((s) => [s, selects[s].value]));
    try {
      await save(d=>{d.settings.deadlines=value;d.settings.ack={};},revision);
      toast('保存しました'); await go('today');
    }catch(e){await message(e);}
  }

  async function resetDeadlines() {
    for (const s of SLOTS) selects[s].value = DEFAULT_DEADLINES[s];
    await saveDeadlines();
  }
}

async function exportBackup() {
  // 共有画面は「押した直後」にしか開けないため、ファイルを先に用意してから確認する
  const data = await seal(await db.exportAll());
  await db.prepareBackup(data);
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const name = `お薬チェック_控え_${dateKey(new Date()).replaceAll('-', '')}.json`;
  if(blob.size>MAX_BYTES) throw Error('控えが大きすぎます。写真の容量をご確認ください。');
  let file=null;
  try{ if(IS_IOS&&navigator.canShare){ file=new File([blob],name,{type:'application/json'}); if(!navigator.canShare({files:[file]}))file=null; } }catch{file=null;}
  const where=file?'次の画面で「ファイルに保存」を選び、「お薬チェック」フォルダを選んでください。'
    :fileState.mode?'パソコンの「ダウンロード」フォルダに保存されます。':'「ダウンロード」フォルダに保存されます。';
  if(!await confirmBox('控えを保存しますか？',['ファイル名　'+name,where,'薬、写真、記録を含むファイルです。ほかの方に渡さないようご注意ください。'],'書き出す'))return;
  if(file){
    try{ await navigator.share({files:[file],title:name}); }
    catch(e){
      if(e&&e.name==='AbortError'){toast('保存を取りやめました');return;}
      throw Error('共有画面を開けませんでした。もう一度「控えを書き出す」を押してください。');
    }
  }else{
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }
  if(!await alertBox({kind:'info',title:'ファイルを保存できましたか？',
    lines:[name,'保存先にファイルがあることを確認してから「はい」を押してください。'],
    buttons:[{label:'まだ確認できない',value:false},{label:'はい',value:true,class:'primary'}]}))return;
  try{localStorage.setItem('okusuri-v203-confirmed',new Date().toLocaleString('ja-JP'));localStorage.setItem(LAST_AT,new Date().toISOString());}catch{}
  toast(lastExport()?'控えの保存を確認しました':'端末に確認日時を保存できませんでした');await refresh();
}
export function lastExport(){try{return localStorage.getItem('okusuri-v203-confirmed');}catch{return null;}}

async function importBackup(file,revision) {
  if(file.size>MAX_BYTES) throw Error('64MBを超える控えは読み込めません。');
  let data;
  try{data=JSON.parse(await file.text());}catch{throw Error('控えファイルの内容を読み取れません。');}
  const signed=await verify(data);
  const ready=await db.prepareBackup(data);
  delete ready.sha256;delete ready.integrity;delete ready.fileRevision;
  const issues=reviewIssues(ready);
  checkSize(ready);
  const lines=[...(fileState.broken?['破損したPC原本を退避して復旧します。']:[]),signed?'SHA-256 一致':'旧形式のため照合値がありません。ご自身の控えか確認してください。',
    ...issues.map(s=>'要確認　'+s),'現在　薬 '+state.meds.length+'件・記録 '+state.intakes.length+'件',
    '控え　薬 '+ready.medicines.length+'件・記録 '+ready.intakes.length+'件',
    data.format===1?'旧版から移します。日数のない薬は期間未確認になります。':data.format===2?'v2.0 の控えです。':'v2.1 の控えです。',
    '現在の修正版の記録をすべて置き換えます。'];
  if(!await confirmBox('控えを読み込みますか？',lines,'置き換える','danger'))return;
  if(!ready.medicines.length&&!await confirmBox('空の控えです',['すべての記録を消すことになります。'],'空にする','danger'))return;
  ready.settings.ack={};
  await save(ready,revision,true);
  toast('読み込みと照合が完了しました');await go('today');
}

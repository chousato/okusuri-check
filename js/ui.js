import { isPhotoUrl } from './backup.js';
import { makePlan, inventory, stockNotice, timingOf, TIMING_LABEL } from './plan.js';
import { SLOT_LABEL } from './rules.js';
// 画面部品の小さな道具集（文字は必ず textContent で入れ、画面の崩れや不正な書き込みを防ぐ）

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

/** 部品を並べる（入れ子の配列や空欄も受け付ける。el.append は受け付けないので必ずこちらを使う） */
export function add(el, ...children) { append(el, children); return el; }

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === undefined || c === null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

// ---- 画面いっぱいの警告・確認（同時に2つ出さないよう順番待ちにする） ----
let queue = Promise.resolve();

function showDialog(build) {
  const run = () => new Promise((resolve) => {
    const overlay = document.getElementById('overlay');
    clear(overlay);
    const previous=document.activeElement;
    const background=[document.querySelector('main'),document.querySelector('nav'),document.getElementById('sync')].filter(Boolean);
    const handle=e=>{
      if(e.key==='Escape') overlay.querySelector('[data-cancel]')?.click();
      if(e.key!=='Tab') return;
      const buttons=[...overlay.querySelectorAll('button,input:not([type=radio]),input[type=radio]:checked,select,textarea')].filter(n=>!n.disabled);
      const pos=buttons.indexOf(document.activeElement);
      e.preventDefault();
      buttons[(pos+(e.shiftKey?-1:1)+buttons.length)%buttons.length].focus();
    };
    const close = (value) => {
      document.removeEventListener('keydown',handle);
      background.forEach(n=>n.inert=false);
      if(previous?.isConnected) previous.focus({preventScroll:true});
      overlay.hidden = true;
      clear(overlay);
      document.body.style.overflow = '';
      resolve(value);
    };
    overlay.append(build(close));
    overlay.hidden = false;
    document.body.style.overflow = 'hidden';
    background.forEach(n=>n.inert=true);
    document.addEventListener('keydown',handle);
    const box=overlay.firstElementChild;
    // 削除など取り返しのつかない確認は、長い画面でも必ず「やめる」を選んだ状態で開く。
    const initial=box.dataset.focus==='cancel' ? box.querySelector('[data-cancel]') :
      box.scrollHeight>box.clientHeight ? box.querySelector('.dlg-title') :
      box.querySelector('[data-cancel]') || box.querySelector('button');
    initial.focus({preventScroll:true});
    box.scrollTop=0;
  });
  const p = queue.then(run);
  queue = p.catch(() => {});
  return p;
}

/**
 * 警告画面。
 * @param {object} o
 * @param {'warn'|'info'} o.kind
 * @param {string} o.title
 * @param {Array<string|{text:string,strong?:boolean}>} o.lines
 * @param {string} [o.note] 下に添える注意書き
 * @param {Array<{label:string,value:any,class?:string}>} [o.buttons]
 */
export function alertBox({ kind = 'warn', mark, title, lines = [], note, buttons, focusCancel = false }) {
  const btns = buttons || [{ label: 'わかりました', value: true, class: 'primary' }];
  return showDialog((close) => h('div', { class: `dialog ${kind}`, role: 'alertdialog', 'data-focus': focusCancel ? 'cancel' : null, 'aria-modal': 'true', 'aria-labelledby':'dlg-title' },
    mark ? h('div', { class: 'dlg-mark', 'aria-hidden': 'true', text: mark }) : null,
    h('p', { class: 'dlg-title', id:'dlg-title', tabindex:'-1', text: title }),
    lines.map((l) => typeof l === 'string'
      ? h('p', { class: 'dlg-line', text: l })
      : h('p', { class: `dlg-line ${l.strong ? 'strong' : ''}`, text: l.text })),
    note ? h('p', { class: 'dlg-note', text: note }) : null,
    h('div', { class: 'btn-row' }, btns.map((b) => h('button', {
      type: 'button', class: b.class || '', text: b.label, 'data-cancel': b.value===false, onclick: () => close(b.value),
    }))),
  ));
}

/** 入力欄を含む確認画面。build(close) で中身を作る（中止日時の指定などで使う）。 */
export function formBox(build) { return showDialog(build); }

/** 「はい／いいえ」の確認。true が返れば実行する。 */
export function confirmBox(title, lines = [], okLabel = 'はい', okClass = 'primary') {
  return alertBox({
    kind: 'info', title, lines,
    buttons: [
      { label: okLabel, value: true, class: okClass },
      { label: 'やめる', value: false },
    ],
  });
}

let toastTimer;
export function toast(message) {
  const t = document.getElementById('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2500);
}

// ---- 日付・数の表示 ----
const WD = ['日', '月', '火', '水', '木', '金', '土'];

/** '2026-12-12' → '12月12日（土）' */
export function formatDateJa(key, withYear = false) {
  const [y, m, d] = key.split('-').map(Number);
  const wd = WD[new Date(y, m - 1, d).getDay()];
  return `${withYear ? `${y}年` : ''}${m}月${d}日（${wd}）`;
}

/** Date または ISO 文字列 → '8:05' */
export function formatTime(t) {
  if(!t) return '時刻不明';
  const d = t instanceof Date ? t : new Date(t);
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatDose(med) {
  // 「朝1錠、夕2錠」のように回ごとに量が違う薬は量を空にし、メモを表示する
  if (med.dose === null || med.dose === undefined || med.dose === '') return med.note ? med.note : '量は未入力';
  return `1回 ${formatNumber(med.dose)}${med.unit || ''}`;
}

/** 食事との関係の表示（「食前」など）。指定がなければ空文字 */
export function timingText(med, slot) {
  const t = timingOf(med, slot);
  return t ? TIMING_LABEL[t] : '';
}

/** 飲む時間の表示：「朝（食前）・晩（食後）」。頓服は「必要なときに飲む（頓服）」 */
export function whenText(med) {
  if (med.kind === 'prn') return '必要なときに飲む（頓服）';
  return (med.slots || []).map((s) => SLOT_LABEL[s] + (timingText(med, s) ? '（' + timingText(med, s) + '）' : '')).join('・');
}

export function formatNumber(n) {
  return String(n);
}

export function photoEl(med, cls = 'photo') {
  if (isPhotoUrl(med.photo)) return h('img', { class: cls, src: med.photo, alt: '' });
  return h('div', { class: cls === 'photo' ? 'photo-ph' : cls, 'aria-hidden': 'true', text: '💊' });
}
export function actualTime(t) {
  if(!t) return '時刻不明';
  if(typeof t==='object' && 'takenAt' in t) {
    if(!t.takenAt) return '時刻不明';
    if(!t.takenLocal) return actualTime(t.takenAt)+'（端末での表示・当時の時差不明）';
    const {local,offsetMinutes,timeZone}=t.takenLocal;
    const display=Number(local.slice(5,7))+'月'+Number(local.slice(8,10))+'日 '+Number(local.slice(11,13))+local.slice(13,16);
    const offset=Math.abs(offsetMinutes);
    const zone='UTC'+(offsetMinutes<0?'-':'+')+String(Math.floor(offset/60)).padStart(2,'0')+':'+String(offset%60).padStart(2,'0');
    return display+(-new Date(t.takenAt).getTimezoneOffset()===offsetMinutes?'':'（記録時 '+(timeZone?timeZone+' ':'')+zone+'）');
  }
  const d=new Date(t);
  return (d.getMonth()+1)+'月'+d.getDate()+'日 '+formatTime(d);
}
export function reviewMark(i) {
  return i?.reviewReasons?.length?'　⚠ 要確認（'+i.reviewReasons.join('、')+'）':'';
}
export function period(m) {
  if (m.kind==='prn') return '頓服・定時予定なし'+(m.total!=null?'（計'+m.total+m.unit+'）':'');
  if (m.legacy) return '期間未確認（旧版）';
  const p=makePlan(m);
  const when=x=>formatDateJa(x.date,true)+' '+SLOT_LABEL[x.slot];
  const every=p.intervalDays>=2?p.intervalDays+'日ごと・':'';
  return '初回 '+when(p.first)+' 〜 最終 '+when(p.last)+'（'+every+p.count+'回・計'+p.total+m.unit+'）';
}
/** 飲む日を短く並べる：「1月4日（月）・6日（水）・8日（金）」（同じ月の2つ目からは月を省く） */
export function datesText(dates) {
  return dates.map((d, i) => i && d.slice(0, 7) === dates[i - 1].slice(0, 7) ? formatDateJa(d).replace(/^\d+月/, '') : formatDateJa(d)).join('・');
}
/** 中止の指定を文で表す：「12月20日（日）の昼から中止」。頓服は日付だけ。 */
export function stopText(m, withYear = false) {
  if (!m.stopDate) return '';
  return formatDateJa(m.stopDate, withYear) + (m.kind === 'regular' ? 'の' + SLOT_LABEL[m.stopSlot || 'morning'] : '') + 'から中止';
}
export function balance(m,logs,nextDose=m.kind==='prn'?m.dose:null) {
  return stockNotice(m,inventory(m,logs,nextDose));
}
export function message(error) {
  return alertBox({kind:'warn',title:'ご確認ください',lines:[error?.name==='QuotaExceededError'?'空き容量が足りず保存できません。':error?.message||String(error)]});
}

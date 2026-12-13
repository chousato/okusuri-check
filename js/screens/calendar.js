// カレンダー（設計書 3.3）：月表示と週表示を切り替える
import { add } from '../ui.js';
import { state, go, refresh } from '../app.js';
import { SLOTS, SLOT_LABEL, dateKey, addDays, dayMark, slotMark, visibleSlots, todayKey } from '../rules.js';
import {byDate} from '../rules.js';
import { h } from '../ui.js';

const WD = ['日', '月', '火', '水', '木', '金', '土'];
const MARK = { all: '◎', missed: '△', pending: '・', none: '', future: '予' };
const MARK_TEXT = { all: '全て記録済み', missed: '未記録あり', pending: 'まだ途中', none: '定時予定なし', future: '予定あり' };

let view = 'month';
let anchor = null; // 表示している月・週の基準日

export function renderCalendar(main) {
  const rows=byDate(state.intakes);
  const now = new Date();
  const today = todayKey(now);
  if (!anchor) anchor = today;

  add(main, 
    h('h1', { text: 'カレンダー' }),
    h('div', { class: 'toggle', role: 'group', 'aria-label': '表示の切り替え' },
      h('button', { type: 'button', class: view === 'month' ? 'on' : '', 'aria-pressed': String(view === 'month'), text: '月で見る', onclick: () => { view = 'month'; refresh(); } }),
      h('button', { type: 'button', class: view === 'week' ? 'on' : '', 'aria-pressed': String(view === 'week'), text: '週で見る', onclick: () => { view = 'week'; refresh(); } })),
  );
  if (view === 'month') month(main, now, today, rows);
  else week(main, now, today, rows);

  add(main, 
    h('div', { class: 'legend' },
      h('span', { text: '◎ 全て記録済み' }), h('span', { text: '△ 未記録あり' }), h('span', { text: '・ まだ途中' }),h('span',{text:'予 予定あり ／ 頓 頓服の記録'})),
    h('p', { class: 'muted small', text: '日付を押すと、その日の記録を見たり直したりできます。' }),
    anchor !== today ? h('button', { type: 'button', class: 'wide', text: '今日に戻る', onclick: () => { anchor = today; refresh(); } }) : null,
  );
}

function month(main, now, today, rows) {
  const [y, m] = anchor.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const days = new Date(y, m, 0).getDate();
  const move = (n) => { anchor = dateKey(new Date(y, m - 1 + n, 1)); refresh(); };

  add(main, h('div', { class: 'cal-nav' },
    h('button', { type: 'button', text: '◀ 前', 'aria-label': '前の月', onclick: () => move(-1) }),
    h('div', { class: 'cal-title', text: `${y}年${m}月` }),
    h('button', { type: 'button', text: '次 ▶', 'aria-label': '次の月', onclick: () => move(1) })));

  const cells = WD.map((w, i) => h('div', { class: `wd ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}`, text: w }));
  for (let i = 0; i < first.getDay(); i++) cells.push(h('div', { class: 'cal-day blank', 'aria-hidden': 'true' }));
  for (let d = 1; d <= days; d++) {
    const key = dateKey(new Date(y, m - 1, d));
    const mark = dayMark(state.meds, rows(key), key, now, state.deadlines);
    const wd = new Date(y, m - 1, d).getDay();
    const prn=rows(key).filter(i=>!i.slot).length;
    cells.push(h('button', {
      type: 'button',
      class: `cal-day ${mark} ${key === today ? 'today' : ''} ${wd === 0 ? 'sun' : wd === 6 ? 'sat' : ''}`,
      'aria-label': `${m}月${d}日 ${MARK_TEXT[mark]}${prn?"/ 頓服"+prn+"件":""}${key === today ? '（今日）' : ''}`,
      onclick: () => go('day', { date: key }),
    }, h('span', { class: 'num', text: String(d) }), h('span', { class: 'mark', text: MARK[mark] }),prn?h('small',{text:'頓'+prn}):null));
  }
  add(main, h('div', { class: 'cal-grid' }, cells));
}

function week(main, now, today, rows) {
  const [y, m, d] = anchor.split('-').map(Number);
  const start = dateKey(new Date(y, m - 1, d - new Date(y, m - 1, d).getDay())); // 日曜はじまり
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const move = (n) => { anchor = addDays(start, n * 7); refresh(); };
  const fmt = (k) => { const [, mm, dd] = k.split('-').map(Number); return `${mm}/${dd}`; };

  // この週に薬のある時間帯だけを列にする
  const slots = SLOTS.filter((s) => dates.some((k) => visibleSlots(state.meds, k).includes(s)||rows(k).some(i=>i.slot===s)));

  add(main, h('div', { class: 'cal-nav' },
    h('button', { type: 'button', text: '◀ 前', 'aria-label': '前の週', onclick: () => move(-1) }),
    h('div', { class: 'cal-title', text: `${fmt(dates[0])} 〜 ${fmt(dates[6])}` }),
    h('button', { type: 'button', text: '次 ▶', 'aria-label': '次の週', onclick: () => move(1) })));

  const counts=dates.map(d=>rows(d).filter(i=>!i.slot).length);
  const showPrn=counts.some(Boolean);
  if (!slots.length&&!showPrn)add(main,h('p',{text:'この週に定時の予定はありません。'}));
  const head = h('tr', {}, h('th', { text: '日付' }), slots.map((s) => h('th', { text: SLOT_LABEL[s] })),showPrn?h('th',{text:'頓服'}):null);
  const body = dates.map((k,index) => {
    const wd = WD[new Date(...k.split('-').map((v, i) => (i === 1 ? Number(v) - 1 : Number(v)))).getDay()];
    const isToday = k === today;
    return h('tr', {},
      h('td', { class: `day-cell ${isToday ? 'today-row' : ''}` },
        h('button', { type: 'button', text: `${fmt(k)}（${wd}）`, 'aria-label': `${k} の記録`, onclick: () => go('day', { date: k }) })),
      slots.map((s) => {
        const mk = slotMark(state.meds, rows(k), k, s, now, state.deadlines);
        const text = { all: '◎', missed: '△', pending: '未', none: '－', future: '予' }[mk];
        return h('td', { class: `${mk} ${isToday ? 'today-row' : ''}` },
          h('button', { type: 'button', text, 'aria-label': `${k} ${SLOT_LABEL[s]} ${MARK_TEXT[mk]}`, onclick: () => go('day', { date: k }) }));
      }),showPrn?h('td',{},h('button',{text:String(counts[index]),'aria-label':k+' 頓服 '+counts[index]+'件',onclick:()=>go('day',{date:k})})):null);
  });
  add(main, h('table', { class: 'week-table' }, h('thead', {}, head), h('tbody', {}, body)));
}

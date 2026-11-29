/* ===========================================================
   app.js — 캘린더 투두
   · 구글 캘린더 14일 일정(레이카 푸시) + 할 일을 한 화면에
   · 링크의 #k= 열쇠로만 복호화 · 기기 간 암호화 동기화
   =========================================================== */

import * as store from './store.js?v=1104';
import { looksLikeKey } from './crypto.js?v=1104';
import * as sync from './sync.js?v=1104';

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const POLL_MS = 15000;
const CAL_REFRESH_MS = 5 * 60 * 1000;

const el = (id) => document.getElementById(id);

const state = {
  today: ymd(new Date()),
  selected: ymd(new Date()),
  todos: [],
  cal: null,
  sync: null,
  ui: store.loadUi(),
  lastCalSync: null,
  lastTodoSync: null,
  net: 'idle', // idle | ok | offline | key
  syncing: false,
  editId: null,
  edDate: null,
  edFreq: 'none',
  edDays: [],
};

/* ───────── 날짜 유틸 ───────── */
function ymd(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function parseYmd(s) {
  const [y, m, d] = String(s).split('-').map(Number);
  return new Date(y, m - 1, d);
}
function shift(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}
function monthDay(s) {
  const d = parseYmd(s);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function fullDate(s) {
  const d = parseYmd(s);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${WD[d.getDay()]}요일`;
}
function relDate(s) {
  if (s === state.today) return '오늘';
  if (s === shift(state.today, 1)) return '내일';
  if (s === shift(state.today, -1)) return '어제';
  return monthDay(s);
}
function weekEnd() {
  const d = parseYmd(state.today);
  const add = (7 - d.getDay()) % 7;
  return shift(state.today, add);
}
function clock(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function ago(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000) return '방금';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}분 전`;
  return clock(ts);
}
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ───────── 시간 · 반복 ───────── */
/** '09:30' → '오전 9:30', '23:00' → '오후 11:00' */
function fmtTime(hhmm) {
  if (!hhmm) return '';
  const [h, m] = String(hhmm).split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return '';
  const ap = h < 12 ? '오전' : '오후';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${ap} ${h12}:${String(m).padStart(2, '0')}`;
}

/** 반복 할 일이 시작하는 날 (날짜가 없으면 만든 날) */
function repeatStart(t) {
  if (t.date) return t.date;
  return ymd(new Date(t.createdAt || Date.now()));
}

/** 매주 반복의 요일 목록 (비어 있으면 시작일 요일) */
function repeatDays(t) {
  const days = t.repeat && Array.isArray(t.repeat.days) ? t.repeat.days : [];
  if (days.length) return days;
  return [parseYmd(repeatStart(t)).getDay()];
}

/** '🔁' 옆에 붙는 짧은 이름 */
function repeatLabel(t) {
  if (!t.repeat) return '';
  switch (t.repeat.freq) {
    case 'daily': return '매일';
    case 'weekdays': return '평일';
    case 'weekly': return `매주 ${repeatDays(t).map((d) => WD[d]).join('·')}`;
    case 'monthly': return `매월 ${parseYmd(repeatStart(t)).getDate()}일`;
    default: return '';
  }
}

/** 이 할 일이 그 날짜에 나와야 하는가 (반복) */
function occursOn(t, day) {
  if (!t.repeat) return false;
  const start = repeatStart(t);
  if (day < start) return false;
  const d = parseYmd(day);
  switch (t.repeat.freq) {
    case 'daily': return true;
    case 'weekdays': return d.getDay() >= 1 && d.getDay() <= 5;
    case 'weekly': return repeatDays(t).includes(d.getDay());
    case 'monthly': return d.getDate() === parseYmd(start).getDate();
    default: return false;
  }
}

/** 그 날짜에 완료했는가 · 반복은 날짜별(doneDates), 한 번짜리는 전역(done) */
function itemDone(t, day) {
  if (t.repeat) return !!(t.doneDates && t.doneDates[day]);
  return !!t.done;
}
function itemDoneAt(t, day) {
  if (t.repeat) return (t.doneDates && t.doneDates[day]) || 0;
  return t.doneAt || 0;
}

/* ───────── 렌더 ───────── */
function render() {
  renderHeader();
  renderWeek();
  renderEvents();
  renderTodos();
  renderSync();
  renderAddChips();
}

function renderHeader() {
  el('headDate').textContent = fullDate(state.selected);
}

function renderWeek() {
  const strip = el('weekStrip');
  const first = state.today;
  let html = '';
  for (let i = 0; i < 14; i++) {
    const d = shift(first, i);
    const date = parseYmd(d);
    const cls = ['day'];
    if (date.getDay() === 0) cls.push('is-sun');
    if (date.getDay() === 6) cls.push('is-sat');
    if (d === state.today) cls.push('is-today');
    if (d === state.selected) cls.push('is-sel');
    const hasEvent = eventsOn(d).length > 0;
    const hasTodo = state.todos.some((t) => !t.deleted && isRelevant(t, d) && !itemDone(t, d));
    const wdLabel = date.getDate() === 1 ? `${date.getMonth() + 1}월` : WD[date.getDay()];
    const wdCls = date.getDate() === 1 ? 'day__wd day__wd--mon' : 'day__wd';
    html += `<button type="button" class="${cls.join(' ')}" data-date="${d}" aria-pressed="${d === state.selected}">
      <span class="${wdCls}">${wdLabel}</span>
      <span class="day__num">${date.getDate()}</span>
      <span class="day__dots">${hasEvent ? '<i class="e"></i>' : ''}${hasTodo ? '<i class="t"></i>' : ''}</span>
    </button>`;
  }
  strip.innerHTML = html;
  const sel = strip.querySelector('.is-sel');
  if (sel) sel.scrollIntoView({ block: 'nearest', inline: 'center' });
}

/* ───────── 일정 ───────── */
function eventCovers(e, day) {
  const s = String(e.start || '').slice(0, 10);
  if (!s) return false;
  if (e.allDay) {
    const en = String(e.end || '').slice(0, 10);
    if (!en || en <= s) return day === s;
    return day >= s && day < en;
  }
  const en = String(e.end || '').slice(0, 10);
  if (!en || en === s) return day === s;
  if (day < s) return false;
  if (day > en) return false;
  if (day === en) return String(e.end || '').slice(11, 16) !== '00:00';
  return true;
}

function eventsOn(day) {
  const evs = (state.cal?.events || []).filter((e) => eventCovers(e, day));
  return evs.sort((a, b) => {
    if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
    return String(a.start).localeCompare(String(b.start)) || String(a.title).localeCompare(String(b.title));
  });
}

function eventHtml(e) {
  const color = state.cal?.calendars?.[e.cid]?.color || '#2563eb';
  const startDay = String(e.start).slice(0, 10);
  const endDay = String(e.end || '').slice(0, 10);
  let time;
  if (e.allDay) {
    const multi = endDay && endDay > shift(startDay, 0) && endDay !== shift(startDay, 1) && endDay > startDay;
    time = `<span>종일</span>${multi ? `<small>~${monthDay(shift(endDay, -1))}</small>` : ''}`;
  } else {
    const t = String(e.start).slice(11, 16);
    const sameDay = endDay === startDay;
    const t2 = sameDay ? String(e.end || '').slice(11, 16) : '';
    time = `<span>${t}</span>${t2 && t2 !== '00:00' ? `<small>~${t2}</small>` : ''}`;
  }
  const sub = e.location
    ? `<span class="event__sub"><svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5.25 7 13 7 13s7-7.75 7-13a7 7 0 0 0-7-7Zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5Z" fill="currentColor"/></svg>${esc(e.location)}</span>`
    : '';
  const inner = `<span class="event__time">${time}</span>
      <span class="event__body"><span class="event__title">${esc(e.title)}</span>${sub}</span>`;
  const cls = `event${e.allDay ? ' is-allday' : ''}`;
  const style = `style="--c:${esc(color)}"`;
  if (e.link) {
    return `<a class="${cls}" ${style} href="${esc(e.link)}" target="_blank" rel="noopener">${inner}</a>`;
  }
  return `<div class="${cls}" ${style}>${inner}</div>`;
}

function renderEvents() {
  const box = el('eventList');
  const evs = eventsOn(state.selected);
  el('eventCount').textContent = evs.length ? `${evs.length}개` : '';

  if (!state.cal) {
    box.innerHTML = `<div class="empty">아직 캘린더를 받지 않았어요.<br>동기화 링크로 열면 <b>레이카가 보낸 14일 일정</b>이 여기에 보여요.</div>`;
    return;
  }
  if (!evs.length) {
    box.innerHTML = `<div class="empty">${state.selected === state.today ? '오늘은' : '이 날은'} 일정이 없어요.</div>`;
    return;
  }
  box.innerHTML = evs.map(eventHtml).join('');
}

/* ───────── 할 일 ───────── */
function isRelevant(t, day) {
  if (t.repeat) return occursOn(t, day); // 반복 할 일은 해당 날짜에만
  if (t.date === day) return true;
  if (t.date === null) return day === state.today ? true : false;
  if (day === state.today && t.date < state.today) return true; // 밀린 할 일
  return false;
}

function sortTodos(a, b) {
  const ta = a.t, tb = b.t;
  // 밀린 할 일 → 오늘(반복 포함) → 날짜 없음
  const rank = (t) => (t.repeat ? 1 : t.date === null ? 2 : t.date < state.selected ? 0 : 1);
  const ra = rank(ta), rb = rank(tb);
  if (ra !== rb) return ra - rb;
  // 시간 있는 것 먼저, 이른 시간 → 늦은 시간
  if (!!ta.time !== !!tb.time) return ta.time ? -1 : 1;
  if (ta.time && tb.time && ta.time !== tb.time) return ta.time < tb.time ? -1 : 1;
  if (!!ta.important !== !!tb.important) return ta.important ? -1 : 1;
  return (ta.createdAt || 0) - (tb.createdAt || 0);
}

/** 반복 규칙 → 구글 캘린더 RRULE */
function repeatRule(t) {
  if (!t.repeat) return '';
  const byDay = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  switch (t.repeat.freq) {
    case 'daily': return 'RRULE:FREQ=DAILY';
    case 'weekdays': return 'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'weekly': return `RRULE:FREQ=WEEKLY;BYDAY=${repeatDays(t).map((d) => byDay[d]).join(',')}`;
    case 'monthly': return `RRULE:FREQ=MONTHLY;BYMONTHDAY=${parseYmd(repeatStart(t)).getDate()}`;
    default: return '';
  }
}

function calUrlFor(t, day) {
  const base = day || t.date || state.selected;
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: t.text,
    details: t.memo || '',
    ctz: 'Asia/Seoul',
  });
  if (t.time) {
    const [h, m] = t.time.split(':').map(Number);
    const s = parseYmd(base);
    s.setHours(h, m, 0, 0);
    const e = new Date(s.getTime() + 30 * 60000);
    const fmt = (d) => `${ymd(d)}T${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`;
    q.set('dates', `${fmt(s)}/${fmt(e)}`);
  } else {
    q.set('dates', `${base.replace(/-/g, '')}/${shift(base, 1).replace(/-/g, '')}`);
  }
  const rule = repeatRule(t);
  if (rule) q.set('recur', rule);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

function tagsFor(it) {
  const t = it.t;
  const day = it.day;
  const out = [];
  if (t.time) out.push(`<span class="tag tag--time">${esc(fmtTime(t.time))}</span>`);
  if (t.repeat) out.push(`<span class="tag tag--repeat">🔁 ${esc(repeatLabel(t))}</span>`);
  if (t.important) out.push('<span class="tag tag--star">★ 중요</span>');
  if (!t.repeat && t.date && t.date !== day) {
    const late = t.date < state.today && !t.done;
    out.push(`<span class="tag${late ? ' tag--late' : ''}">${late ? '지남 · ' : ''}${relDate(t.date)}</span>`);
  }
  if (!t.repeat && t.date === null && day === state.today) out.push('<span class="tag">날짜 없음</span>');
  if (t.memo) out.push(`<span class="tag__memo">📝 ${esc(t.memo)}</span>`);
  return out.join('');
}

function todoHtml(it) {
  const t = it.t;
  const attrs = `data-id="${esc(t.id)}" data-day="${esc(it.day)}"`;
  const check = `<button type="button" class="check" data-act="toggle" aria-pressed="${it.done}" aria-label="${it.done ? '완료 취소' : '완료'}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>`;
  return `<li class="todo${it.done ? ' is-done' : ''}" ${attrs}>
    ${check}
    <div class="todo__main" data-act="edit" role="button" tabindex="0" aria-label="할 일 편집">
      <div class="todo__text">${esc(t.text)}</div>
      <div class="todo__meta">${tagsFor(it)}</div>
    </div>
    <div class="todo__acts">
      <a class="act" data-act="cal" href="${esc(calUrlFor(t, it.day))}" target="_blank" rel="noopener" title="구글 캘린더에 추가" aria-label="구글 캘린더에 추가">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M7 2v2H5.5A2.5 2.5 0 0 0 3 6.5v12A2.5 2.5 0 0 0 5.5 21h13a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 18.5 4H17V2h-2v2H9V2H7Zm12 8v8.5a.5.5 0 0 1-.5.5h-13a.5.5 0 0 1-.5-.5V10h14ZM7 12v2h2v-2H7Zm4 0v2h2v-2h-2Zm4 0v2h2v-2h-2Zm-8 4v2h2v-2H7Zm4 0v2h2v-2h-2Z" fill="currentColor"/></svg>
      </a>
      <button type="button" class="act act--del" data-act="del" title="삭제" aria-label="삭제">✕</button>
    </div>
  </li>`;
}

/** 그 날짜 탭에 보여 줄 항목 (반복은 날짜별 완료 상태를 붙인다) */
function itemsOn(day) {
  const out = [];
  for (const t of state.todos) {
    if (t.deleted || !isRelevant(t, day)) continue;
    out.push({ t, day, done: itemDone(t, day), doneAt: itemDoneAt(t, day) });
  }
  return out;
}

function renderTodos() {
  const items = itemsOn(state.selected);
  const active = items.filter((x) => !x.done).sort(sortTodos);
  const done = items.filter((x) => x.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

  const list = el('todoList');
  if (active.length) {
    list.innerHTML = active.map(todoHtml).join('');
  } else {
    list.innerHTML = `<li class="empty">${done.length ? '남은 할 일이 없어요. 👏' : '할 일을 적어보세요.<br>아래 입력창에 바로 추가할 수 있어요.'}</li>`;
  }

  const bar = el('doneBar');
  const doneList = el('doneList');
  if (done.length) {
    bar.hidden = false;
    bar.setAttribute('aria-expanded', String(!!state.ui.showDone));
    bar.innerHTML = `<span>완료 ${done.length}개</span><span>${state.ui.showDone ? '접기 ▴' : '펼치기 ▾'}</span>`;
    doneList.hidden = !state.ui.showDone;
    doneList.innerHTML = done.map(todoHtml).join('');
  } else {
    bar.hidden = true;
    doneList.hidden = true;
    doneList.innerHTML = '';
  }

  el('todoCount').textContent = active.length ? `${active.length}개 남음` : '';
}

function renderSync() {
  const line = el('syncText');
  const dot = el('syncLine').querySelector('.dot');
  dot.className = 'dot';
  if (!state.sync) {
    dot.classList.add('dot--idle');
    line.textContent = '이 기기에만 저장';
    return;
  }
  if (state.net === 'key') {
    dot.classList.add('dot--warn');
    line.textContent = '열쇠가 맞지 않아요';
    return;
  }
  if (state.net === 'offline') {
    dot.classList.add('dot--off');
    line.textContent = '오프라인 · 이 기기에 저장';
    return;
  }
  const staleMs = state.lastCalSync ? Date.now() - state.lastCalSync : 0;
  if (state.lastCalSync && staleMs > 36 * 3600000) {
    // 매일 아침 갱신이 멈추면 알 수 있게
    dot.classList.add('dot--warn');
    const days = Math.floor(staleMs / 86400000);
    line.textContent = `캘린더 갱신이 ${days}일째 없어요`;
    return;
  }
  const parts = [];
  if (state.lastCalSync) parts.push(`캘린더 ${clock(state.lastCalSync)}`);
  if (state.lastTodoSync) parts.push(`할 일 ${ago(state.lastTodoSync)}`);
  line.textContent = parts.length ? parts.join(' · ') : '동기화 중…';
}

function renderAddChips() {
  document.querySelectorAll('[data-add-when]').forEach((b) => {
    const w = b.dataset.addWhen;
    b.classList.toggle('is-on', state.ui.addWhen === w);
    if (w === 'day') b.textContent = state.selected === state.today ? '오늘' : monthDay(state.selected);
  });
  const star = el('addStar');
  star.setAttribute('aria-pressed', String(!!state.ui.addStar));
  star.classList.toggle('is-on', !!state.ui.addStar);
  renderAddTimeChip();
}

/** 빠른 추가의 시간 칩 · 값이 있으면 '오전 9:30', 없으면 '시간' */
function renderAddTimeChip() {
  const v = el('addTime').value;
  el('addTimeLabel').textContent = v ? fmtTime(v) : '시간';
  const wrap = el('addTime').closest('.pick--time');
  if (wrap) wrap.classList.toggle('is-set', !!v);
}

function dateForAdd() {
  switch (state.ui.addWhen) {
    case 'day': return state.selected;
    case 'tomorrow': return shift(state.today, 1);
    case 'week': return weekEnd();
    case 'none': return null;
    default: return state.selected;
  }
}

/* ───────── 할 일 조작 ───────── */
function touch(t) {
  t.updatedAt = Date.now();
}

function quickAddFreq() {
  const v = el('addRepeat').value;
  return v && v !== 'none' ? v : null;
}

function addTodo(text) {
  const now = Date.now();
  const freq = quickAddFreq();
  let date = dateForAdd();
  if (freq && !date) date = state.today; // 반복은 시작일이 있어야 한다
  const repeat = freq
    ? { freq, days: freq === 'weekly' ? [parseYmd(date).getDay()] : [] }
    : null;
  const t = store.normalizeTodo({
    id: store.newId(),
    text,
    date,
    time: el('addTime').value || null,
    repeat,
    important: !!state.ui.addStar,
    createdAt: now,
    updatedAt: now,
  });
  state.todos.unshift(t);
  store.saveTodos(state.todos);
  schedulePush();
  renderTodos();
  renderWeek();

  // 한 번 넣은 시간·반복이 다음 입력에 따라오지 않게 되돌린다
  el('addTime').value = '';
  el('addRepeat').value = 'none';
  renderAddTimeChip();
  if (t.repeat) toast(`${repeatLabel(t)} 반복으로 넣었어요`);
  else if (t.time) toast(`${fmtTime(t.time)} 할 일로 넣었어요`);
  return t;
}

function updateTodo(id, patch) {
  const t = state.todos.find((x) => x.id === id && !x.deleted);
  if (!t) return null;
  Object.assign(t, patch, { updatedAt: Date.now() });
  store.saveTodos(state.todos);
  schedulePush();
  renderTodos();
  renderWeek();
  return t;
}

function toggleDone(id, day) {
  const t = state.todos.find((x) => x.id === id && !x.deleted);
  if (!t) return;
  if (t.repeat) {
    // 반복 할 일은 날짜별로 독립 체크
    const date = day || state.selected;
    const map = { ...(t.doneDates || {}) };
    const on = !map[date];
    if (on) map[date] = Date.now();
    else delete map[date];
    updateTodo(id, { doneDates: map, done: false, doneAt: null });
    toast(on ? `${relDate(date)} 완료했어요` : '완료를 취소했어요');
    return;
  }
  const done = !t.done;
  updateTodo(id, { done, doneAt: done ? Date.now() : null });
  toast(done ? '완료했어요' : '완료를 취소했어요');
}

function deleteTodo(id) {
  const t = state.todos.find((x) => x.id === id && !x.deleted);
  if (!t) return;
  // 다른 기기에도 지워지도록 tombstone 으로 남긴다
  Object.assign(t, { deleted: true, updatedAt: Date.now() });
  store.saveTodos(state.todos);
  schedulePush();
  renderTodos();
  renderWeek();
  toast(t.repeat ? '반복 할 일을 지웠어요' : '삭제했어요');
}

/* ───────── 동기화 ───────── */
let pushTimer = null;
let pushing = false;
let pushAgain = false;
let lastCalPull = 0;
let pollTimer = null;

function schedulePush() {
  if (!state.sync) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => flushPush(), 600);
}

function sameItems(a, b) {
  const sig = (t) => [
    t.id, t.text, t.date, t.time,
    t.repeat ? `${t.repeat.freq}:${(t.repeat.days || []).join(',')}` : '',
    Object.keys(t.doneDates || {}).sort().map((k) => `${k}=${t.doneDates[k]}`).join(';'),
    t.important, t.memo, t.done, t.updatedAt, !!t.deleted,
  ].join('|');
  const key = (x) => JSON.stringify(x.map(sig).sort());
  return key(a) === key(b);
}

function mergeTodos(local, remote) {
  const map = new Map();
  for (const t of [...local, ...remote]) {
    const prev = map.get(t.id);
    if (!prev) { map.set(t.id, t); continue; }
    const newer = (t.updatedAt || 0) - (prev.updatedAt || 0);
    if (newer > 0) map.set(t.id, t);
    else if (newer === 0 && t.deleted && !prev.deleted) map.set(t.id, t);
  }
  const cutoff = Date.now() - 30 * 86400000;
  const out = [];
  for (const t of map.values()) {
    if (t.deleted && (t.updatedAt || 0) < cutoff) continue; // 오래된 tombstone 정리
    out.push(t);
  }
  return out;
}

async function flushPush() {
  if (!state.sync) return;
  if (pushing) { pushAgain = true; return; }
  pushing = true;
  try {
    await sync.pushTodos(state.sync, {
      app: 'calendar-todo',
      v: 1,
      updatedAt: Date.now(),
      items: state.todos,
    });
    state.lastTodoSync = Date.now();
    state.net = 'ok';
  } catch (e) {
    state.net = e.status === 401 || e.status === 403 ? 'key' : 'offline';
  } finally {
    pushing = false;
    if (pushAgain) { pushAgain = false; schedulePush(); }
    renderSync();
  }
}

async function pullCalendar() {
  if (!state.sync) return;
  try {
    const snap = await sync.fetchCalendar(state.sync);
    if (snap && Array.isArray(snap.events)) {
      state.cal = snap;
      store.saveCalendar(snap);
      const ts = Date.parse(snap.pushedAt || '') || Date.now();
      state.lastCalSync = ts;
      state.net = 'ok';
      lastCalPull = Date.now();
      renderEvents();
      renderWeek();
    } else if (snap === null) {
      lastCalPull = Date.now();
    }
  } catch (e) {
    if (e.code === 'key') state.net = 'key';
    else state.net = 'offline';
  }
  renderSync();
}

async function pullTodos() {
  if (!state.sync) return;
  try {
    const remote = await sync.fetchTodos(state.sync);
    const rem = Array.isArray(remote?.items) ? remote.items.map(store.normalizeTodo) : [];
    const merged = mergeTodos(state.todos, rem);
    const localChanged = !sameItems(merged, state.todos);
    if (localChanged) {
      state.todos = merged;
      store.saveTodos(merged);
      renderTodos();
      renderWeek();
    } else {
      state.todos = merged;
    }
    if (!sameItems(merged, rem)) {
      // 내 기기에만 있던 변경(오프라인 추가 등)을 서버로 올린다
      await sync.pushTodos(state.sync, { app: 'calendar-todo', v: 1, updatedAt: Date.now(), items: merged });
    }
    state.lastTodoSync = Date.now();
    state.net = 'ok';
  } catch (e) {
    state.net = e.code === 'key' || e.status === 401 || e.status === 403 ? 'key' : 'offline';
  }
  renderSync();
}

async function syncNow(manual = false) {
  if (!state.sync) {
    if (manual) toast('동기화 링크가 없어 이 기기에만 저장하고 있어요');
    return;
  }
  if (state.syncing) return;
  state.syncing = true;
  try {
    await pullCalendar();
    await pullTodos();
    if (manual && state.net === 'ok') toast('동기화했어요');
  } finally {
    state.syncing = false;
    renderSync();
  }
}

function startPolling() {
  clearInterval(pollTimer);
  pollTimer = null;
  if (!state.sync) return;
  pollTimer = setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    pullTodos();
    if (Date.now() - lastCalPull > CAL_REFRESH_MS) pullCalendar();
  }, POLL_MS);
}

/* ───────── 토스트 ───────── */
let toastTimer = null;
function toast(msg) {
  const t = el('toast');
  t.textContent = msg;
  t.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('is-on'), 1800);
}

/* ───────── 편집 시트 ───────── */
function openEditor(id) {
  const t = state.todos.find((x) => x.id === id && !x.deleted);
  if (!t) return;
  state.editId = id;
  state.edDate = t.date;
  state.edFreq = t.repeat ? t.repeat.freq : 'none';
  state.edDays = t.repeat && t.repeat.freq === 'weekly' ? [...repeatDays(t)] : [];
  el('edText').value = t.text;
  el('edMemo').value = t.memo || '';
  el('edTime').value = t.time || '';
  el('edStar').setAttribute('aria-pressed', String(!!t.important));
  el('edDateInput').value = t.date || '';
  renderEditorDates();
  renderEditorRepeat();
  el('edCalendar').href = calUrlFor(t);
  const sheet = el('editorSheet');
  if (typeof sheet.showModal === 'function') sheet.showModal();
  else sheet.setAttribute('open', '');
  setTimeout(() => el('edText').focus({ preventScroll: true }), 60);
}

function renderEditorDates() {
  document.querySelectorAll('[data-ed-date]').forEach((b) => {
    const w = b.dataset.edDate;
    let on = false;
    if (w === 'none') on = !state.edDate;
    else if (w === 'today') on = state.edDate === state.today;
    else if (w === 'tomorrow') on = state.edDate === shift(state.today, 1);
    else if (w === 'week') on = state.edDate === weekEnd();
    b.classList.toggle('is-on', on);
  });
  el('edDateInput').value = state.edDate || '';
}

function renderEditorRepeat() {
  document.querySelectorAll('[data-rep]').forEach((b) => {
    b.classList.toggle('is-on', b.dataset.rep === state.edFreq);
  });
  // 매주인데 요일이 비어 있으면 시작일 요일을 기본으로 둔다
  if (state.edFreq === 'weekly' && !state.edDays.length) {
    state.edDays = [parseYmd(state.edDate || state.today).getDay()];
  }
  const wd = el('edWeekdays');
  wd.hidden = state.edFreq !== 'weekly';
  document.querySelectorAll('[data-ed-wd]').forEach((b) => {
    b.classList.toggle('is-on', state.edDays.includes(Number(b.dataset.edWd)));
  });
  el('edDatesHint').textContent = state.edFreq === 'none'
    ? ''
    : '시작일부터 반복해요. 날짜를 비우면 오늘부터 시작합니다.';
}

function editorCalendarUrl() {
  const t = state.todos.find((x) => x.id === state.editId);
  if (!t) return;
  el('edCalendar').href = calUrlFor({
    ...t,
    date: state.edDate,
    time: el('edTime').value || null,
    repeat: state.edFreq === 'none' ? null : { freq: state.edFreq, days: state.edDays },
  }, state.edDate);
}

function closeSheet(id) {
  const sheet = el(id);
  if (typeof sheet.close === 'function') sheet.close();
  else sheet.removeAttribute('open');
}

function saveEditor() {
  const id = state.editId;
  if (!id) return;
  const text = el('edText').value.trim();
  if (!text) { el('edText').focus(); return; }
  const prev = state.todos.find((x) => x.id === id) || {};
  const freq = state.edFreq;
  let date = state.edDate || null;
  if (freq !== 'none' && !date) date = state.today;
  const repeat = freq === 'none'
    ? null
    : { freq, days: freq === 'weekly' ? [...state.edDays].sort((a, b) => a - b) : [] };
  const patch = {
    text,
    date,
    time: el('edTime').value || null,
    repeat,
    important: el('edStar').getAttribute('aria-pressed') === 'true',
    memo: el('edMemo').value.trim(),
  };
  if (!!prev.repeat !== !!repeat) {
    // 반복↔단일을 바꾸면 완료 기록을 새로 시작한다
    patch.done = false;
    patch.doneAt = null;
    patch.doneDates = {};
  }
  updateTodo(id, patch);
  closeSheet('editorSheet');
  toast(repeat ? `${repeatLabel({ ...prev, ...patch })} 반복으로 저장했어요` : '저장했어요');
}

/* ───────── 설정 시트 ───────── */
function currentLink() {
  if (!state.sync) return '';
  const base = `${location.origin}${location.pathname}`;
  return sync.linkFor(base, state.sync.syncId, state.sync.key);
}

function renderSettings() {
  const status = el('syncStatus');
  if (state.sync) {
    const idShort = `${state.sync.syncId.slice(0, 10)}…`;
    const when = state.lastTodoSync ? `마지막 동기화 ${ago(state.lastTodoSync)}` : '동기화 대기 중';
    status.textContent = `동기화 켜짐 · 방 ${idShort} · ${when}`;
  } else {
    status.textContent = '이 기기에만 저장 중이에요. 링크로 열면 일정과 할 일이 기기 간에 오갑니다.';
  }
  el('myLink').value = currentLink() || '동기화 링크 없음';
  el('myLink').scrollLeft = 0;
}

async function copyLink() {
  const v = currentLink();
  if (!v) { toast('동기화 링크가 없어요'); return; }
  try {
    await navigator.clipboard.writeText(v);
    toast('링크를 복사했어요');
  } catch {
    el('myLink').select();
    document.execCommand('copy');
    toast('링크를 복사했어요');
  }
}

function parseLink(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  let url;
  try { url = new URL(s); } catch { return null; }
  const sid = url.searchParams.get('sync');
  const m = (url.hash || '').match(/k=([A-Za-z0-9_-]{40,60})/);
  if (!sid || !m) return null;
  const key = m[1];
  if (!looksLikeKey(key)) return null;
  return { syncId: sid, key };
}

async function joinLink() {
  const cfg = parseLink(el('joinLink').value);
  if (!cfg) { toast('링크 형식이 올바르지 않아요'); return; }
  store.saveSync(cfg);
  state.sync = cfg;
  state.net = 'idle';
  el('joinLink').value = '';
  renderSettings();
  renderSync();
  await syncNow();
  startPolling();
  toast(state.net === 'key' ? '열쇠가 맞지 않아요' : '연결했어요');
}

/* ───────── 이벤트 연결 ───────── */
function bind() {
  el('weekStrip').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-date]');
    if (!b) return;
    state.selected = b.dataset.date;
    renderHeader();
    renderWeek();
    renderEvents();
    renderTodos();
    renderAddChips();
  });

  el('btnToday').addEventListener('click', () => {
    state.today = ymd(new Date());
    state.selected = state.today;
    render();
  });

  el('btnRefresh').addEventListener('click', () => syncNow(true));

  el('btnMore').addEventListener('click', () => {
    renderSettings();
    const s = el('settingsSheet');
    if (typeof s.showModal === 'function') s.showModal();
    else s.setAttribute('open', '');
  });

  el('quickAdd').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const input = el('addInput');
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    addTodo(text);
    input.value = '';
    input.focus();
  });

  el('addChips').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-add-when]');
    if (b) {
      state.ui.addWhen = b.dataset.addWhen;
      store.saveUi({ addWhen: state.ui.addWhen });
      renderAddChips();
      return;
    }
    if (ev.target.closest('#addStar')) {
      state.ui.addStar = !state.ui.addStar;
      store.saveUi({ addStar: state.ui.addStar });
      renderAddChips();
    }
  });

  const todoClick = (ev) => {
    const btn = ev.target.closest('[data-act]');
    const li = ev.target.closest('.todo');
    if (!btn || !li) return;
    const id = li.dataset.id;
    const act = btn.dataset.act;
    if (act === 'cal') {
      toast('구글 캘린더로 이동해요');
      return; // 링크 기본 동작
    }
    ev.preventDefault();
    if (act === 'toggle') toggleDone(id, li.dataset.day);
    else if (act === 'edit') openEditor(id);
    else if (act === 'del') deleteTodo(id);
  };
  el('todoList').addEventListener('click', todoClick);
  el('doneList').addEventListener('click', todoClick);

  el('doneBar').addEventListener('click', () => {
    state.ui.showDone = !state.ui.showDone;
    store.saveUi({ showDone: state.ui.showDone });
    renderTodos();
  });

  el('todoList').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && ev.target.closest('[data-act="edit"]')) {
      ev.preventDefault();
      openEditor(ev.target.closest('.todo').dataset.id);
    }
  });

  document.querySelectorAll('[data-ed-date]').forEach((b) => {
    b.addEventListener('click', () => {
      const w = b.dataset.edDate;
      if (w === 'none') state.edDate = null;
      else if (w === 'today') state.edDate = state.today;
      else if (w === 'tomorrow') state.edDate = shift(state.today, 1);
      else if (w === 'week') state.edDate = weekEnd();
      renderEditorDates();
      renderEditorRepeat();
      editorCalendarUrl();
    });
  });

  el('edDateInput').addEventListener('change', () => {
    state.edDate = el('edDateInput').value || null;
    renderEditorDates();
    renderEditorRepeat();
    editorCalendarUrl();
  });

  document.querySelectorAll('[data-rep]').forEach((b) => {
    b.addEventListener('click', () => {
      state.edFreq = b.dataset.rep;
      if (state.edFreq === 'weekly' && !state.edDays.length) {
        state.edDays = [parseYmd(state.edDate || state.today).getDay()];
      }
      renderEditorRepeat();
      editorCalendarUrl();
    });
  });

  document.querySelectorAll('[data-ed-wd]').forEach((b) => {
    b.addEventListener('click', () => {
      const d = Number(b.dataset.edWd);
      const i = state.edDays.indexOf(d);
      if (i >= 0) {
        if (state.edDays.length === 1) { toast('요일은 하나 이상 골라야 해요'); return; }
        state.edDays.splice(i, 1);
      } else {
        state.edDays.push(d);
      }
      state.edDays.sort((x, y) => x - y);
      renderEditorRepeat();
      editorCalendarUrl();
    });
  });

  el('edTime').addEventListener('change', () => editorCalendarUrl());
  el('addTime').addEventListener('input', renderAddTimeChip);
  el('addTime').addEventListener('change', renderAddTimeChip);
  el('edTimeClear').addEventListener('click', () => {
    el('edTime').value = '';
    editorCalendarUrl();
  });

  el('edStar').addEventListener('click', () => {
    const b = el('edStar');
    b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
  });

  el('edSave').addEventListener('click', saveEditor);
  el('editorForm').addEventListener('submit', (ev) => { ev.preventDefault(); saveEditor(); });

  el('edDelete').addEventListener('click', () => {
    if (!state.editId) return;
    deleteTodo(state.editId);
    closeSheet('editorSheet');
  });

  el('btnCopyLink').addEventListener('click', copyLink);
  el('btnJoin').addEventListener('click', joinLink);
  el('btnSyncNow').addEventListener('click', () => syncNow(true));
  el('btnLeave').addEventListener('click', () => {
    store.clearSync();
    state.sync = null;
    state.net = 'idle';
    state.lastTodoSync = null;
    startPolling();
    renderSync();
    renderSettings();
    toast('이 기기에서만 저장해요');
  });
  el('btnCloseSettings').addEventListener('click', () => closeSheet('settingsSheet'));

  // 바깥(backdrop) 누르면 닫기
  for (const id of ['editorSheet', 'settingsSheet']) {
    el(id).addEventListener('click', (ev) => {
      if (ev.target === el(id)) closeSheet(id);
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const t = ymd(new Date());
    if (t !== state.today) {
      state.today = t;
      if (state.selected < t) state.selected = t;
      render();
    }
    if (state.sync) syncNow();
  });

  window.addEventListener('online', () => { if (state.sync) syncNow(); });
  window.addEventListener('offline', () => { state.net = 'offline'; renderSync(); });
}

/* ───────── 시작 ───────── */
function boot() {
  state.todos = store.loadTodos();
  state.cal = store.loadCalendar();
  state.ui = store.loadUi();
  state.ui.addWhen = store.loadUi().addWhen || 'day';
  if (state.ui.addWhen === 'today') state.ui.addWhen = 'day';

  const urlSync = readUrlSync();
  if (urlSync) {
    store.saveSync(urlSync);
    state.sync = urlSync;
  } else {
    state.sync = store.loadSync();
  }
  if (state.cal?.pushedAt) {
    const ts = Date.parse(state.cal.pushedAt);
    if (!Number.isNaN(ts)) state.lastCalSync = ts;
  }

  bind();
  render();
  document.documentElement.dataset.ready = '1';

  if (state.sync) {
    syncNow();
    startPolling();
  }

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

function readUrlSync() {
  const u = new URL(location.href);
  const sid = u.searchParams.get('sync');
  const m = (u.hash || '').match(/k=([A-Za-z0-9_-]{40,60})/);
  if (!sid || !m) return null;
  if (!looksLikeKey(m[1])) return null;
  return { syncId: sid, key: m[1] };
}

boot();

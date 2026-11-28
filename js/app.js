/* ===========================================================
   app.js — 캘린더 투두
   · 구글 캘린더 14일 일정(레이카 푸시) + 할 일을 한 화면에
   · 링크의 #k= 열쇠로만 복호화 · 기기 간 암호화 동기화
   =========================================================== */

import * as store from './store.js';
import { looksLikeKey } from './crypto.js';
import * as sync from './sync.js';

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
    const hasTodo = state.todos.some((t) => !t.deleted && !t.done && t.date === d);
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
  if (t.date === day) return true;
  if (t.date === null) return day === state.today ? true : false;
  if (day === state.today && t.date < state.today) return true; // 밀린 할 일
  return false;
}

function sortTodos(a, b) {
  const rank = (t) => (t.date === null ? 2 : t.date < state.selected ? 0 : 1);
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (!!a.important !== !!b.important) return a.important ? -1 : 1;
  return (a.createdAt || 0) - (b.createdAt || 0);
}

function calUrlFor(t) {
  const day = t.date || state.selected;
  const start = day.replace(/-/g, '');
  const end = shift(day, 1).replace(/-/g, '');
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: t.text,
    dates: `${start}/${end}`,
    details: t.memo || '',
    ctz: 'Asia/Seoul',
  });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

function tagsFor(t) {
  const out = [];
  if (t.important) out.push('<span class="tag tag--star">★ 중요</span>');
  if (t.date && t.date !== state.selected) {
    const late = t.date < state.today && !t.done;
    out.push(`<span class="tag${late ? ' tag--late' : ''}">${late ? '지남 · ' : ''}${relDate(t.date)}</span>`);
  }
  if (t.date === null && state.selected === state.today) out.push('<span class="tag">날짜 없음</span>');
  if (t.memo) out.push(`<span class="tag__memo">📝 ${esc(t.memo)}</span>`);
  return out.join('');
}

function todoHtml(t) {
  const attrs = `data-id="${esc(t.id)}"`;
  const check = `<button type="button" class="check" data-act="toggle" aria-pressed="${t.done}" aria-label="${t.done ? '완료 취소' : '완료'}">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </button>`;
  return `<li class="todo${t.done ? ' is-done' : ''}" ${attrs}>
    ${check}
    <div class="todo__main" data-act="edit" role="button" tabindex="0" aria-label="할 일 편집">
      <div class="todo__text">${esc(t.text)}</div>
      <div class="todo__meta">${tagsFor(t)}</div>
    </div>
    <div class="todo__acts">
      <a class="act" data-act="cal" href="${esc(calUrlFor(t))}" target="_blank" rel="noopener" title="구글 캘린더에 추가" aria-label="구글 캘린더에 추가">
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M7 2v2H5.5A2.5 2.5 0 0 0 3 6.5v12A2.5 2.5 0 0 0 5.5 21h13a2.5 2.5 0 0 0 2.5-2.5v-12A2.5 2.5 0 0 0 18.5 4H17V2h-2v2H9V2H7Zm12 8v8.5a.5.5 0 0 1-.5.5h-13a.5.5 0 0 1-.5-.5V10h14ZM7 12v2h2v-2H7Zm4 0v2h2v-2h-2Zm4 0v2h2v-2h-2Zm-8 4v2h2v-2H7Zm4 0v2h2v-2h-2Z" fill="currentColor"/></svg>
      </a>
      <button type="button" class="act act--del" data-act="del" title="삭제" aria-label="삭제">✕</button>
    </div>
  </li>`;
}

function renderTodos() {
  const live = state.todos.filter((t) => !t.deleted);
  const active = live.filter((t) => !t.done && isRelevant(t, state.selected)).sort(sortTodos);
  const done = live.filter((t) => t.done && isRelevant(t, state.selected)).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));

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

  const totalActive = live.filter((t) => !t.done && isRelevant(t, state.selected)).length;
  el('todoCount').textContent = totalActive ? `${totalActive}개 남음` : '';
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

function addTodo(text) {
  const now = Date.now();
  const t = store.normalizeTodo({
    id: store.newId(),
    text,
    date: dateForAdd(),
    important: !!state.ui.addStar,
    createdAt: now,
    updatedAt: now,
  });
  state.todos.unshift(t);
  store.saveTodos(state.todos);
  schedulePush();
  renderTodos();
  renderWeek();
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

function toggleDone(id) {
  const t = state.todos.find((x) => x.id === id && !x.deleted);
  if (!t) return;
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
  toast('삭제했어요');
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
  const key = (x) => JSON.stringify(
    x.map((t) => [t.id, t.text, t.date, t.important, t.memo, t.done, t.updatedAt, !!t.deleted])
      .sort((p, q) => p[0].localeCompare(q[0])),
  );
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
  el('edText').value = t.text;
  el('edMemo').value = t.memo || '';
  el('edStar').setAttribute('aria-pressed', String(!!t.important));
  el('edDateInput').value = t.date || '';
  renderEditorDates();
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
  updateTodo(id, {
    text,
    date: state.edDate || null,
    important: el('edStar').getAttribute('aria-pressed') === 'true',
    memo: el('edMemo').value.trim(),
  });
  closeSheet('editorSheet');
  toast('저장했어요');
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
    if (act === 'toggle') toggleDone(id);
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
      const t = state.todos.find((x) => x.id === state.editId);
      if (t) el('edCalendar').href = calUrlFor({ ...t, date: state.edDate });
    });
  });

  el('edDateInput').addEventListener('change', () => {
    state.edDate = el('edDateInput').value || null;
    renderEditorDates();
    const t = state.todos.find((x) => x.id === state.editId);
    if (t) el('edCalendar').href = calUrlFor({ ...t, date: state.edDate });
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

/* ===========================================================
   store.js — 기기 로컬 저장소 (localStorage)
   · 열쇠/동기화 설정, 할 일, 마지막으로 받은 캘린더 스냅샷을 보관한다
   · 서버가 없어도 이 저장소만으로 바로 동작한다
   =========================================================== */

const K = {
  todos: 'ct.todos.v1',
  calendar: 'ct.calendar.v1',
  sync: 'ct.sync.v1',
  ui: 'ct.ui.v1',
};

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/* ── 할 일 ── */
export function loadTodos() {
  const v = read(K.todos, null);
  return Array.isArray(v?.items) ? v.items.map(normalizeTodo) : [];
}

export function saveTodos(items) {
  return write(K.todos, { v: 1, updatedAt: Date.now(), items });
}

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const FREQS = ['daily', 'weekdays', 'weekly', 'monthly'];

/** 'HH:MM' 이거나 null · 예전 항목(time 없음)도 그대로 통과한다 */
export function normalizeTime(v) {
  const s = String(v == null ? '' : v).trim();
  return HHMM_RE.test(s) ? s : null;
}

/** 반복 규칙 { freq, days } 이거나 null · days 는 매주일 때 요일(0=일) 목록 */
export function normalizeRepeat(r) {
  if (!r || typeof r !== 'object') return null;
  const freq = String(r.freq || r.type || '');
  if (!FREQS.includes(freq)) return null;
  const days = Array.isArray(r.days)
    ? [...new Set(r.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b)
    : [];
  return { freq, days };
}

/** 반복 할 일의 날짜별 완료 기록 { 'YYYY-MM-DD': 완료시각 } */
export function normalizeDoneDates(m) {
  const out = {};
  if (!m || typeof m !== 'object' || Array.isArray(m)) return out;
  for (const [k, v] of Object.entries(m)) {
    if (!YMD_RE.test(k)) continue;
    const ts = Number(v);
    if (Number.isFinite(ts) && ts > 0) out[k] = ts;
  }
  return out;
}

export function normalizeTodo(t) {
  return {
    id: String(t.id || newId()),
    text: String(t.text || '').slice(0, 200),
    date: t.date || null,
    time: normalizeTime(t.time),
    repeat: normalizeRepeat(t.repeat),
    doneDates: normalizeDoneDates(t.doneDates),
    important: !!t.important,
    memo: String(t.memo || '').slice(0, 1000),
    done: !!t.done,
    createdAt: Number(t.createdAt) || Date.now(),
    updatedAt: Number(t.updatedAt) || Date.now(),
    doneAt: Number(t.doneAt) || null,
    deleted: !!t.deleted,
  };
}

export function newId() {
  const buf = new Uint8Array(9);
  crypto.getRandomValues(buf);
  let s = '';
  for (const b of buf) s += b.toString(36).padStart(2, '0');
  return `t_${s.slice(0, 12)}`;
}

/* ── 캘린더 스냅샷 ── */
export function loadCalendar() {
  const v = read(K.calendar, null);
  if (!v || !Array.isArray(v.events)) return null;
  return v;
}

export function saveCalendar(snap) {
  return write(K.calendar, snap);
}

/* ── 동기화 설정 { syncId, key, addedAt } ── */
export function loadSync() {
  const v = read(K.sync, null);
  if (!v || !v.syncId || !v.key) return null;
  return v;
}

export function saveSync(cfg) {
  return write(K.sync, { ...cfg, savedAt: Date.now() });
}

export function clearSync() {
  try { localStorage.removeItem(K.sync); } catch { /* noop */ }
}

/* ── 화면 설정 ── */
export function loadUi() {
  return { showDone: false, addWhen: 'day', addStar: false, ...(read(K.ui, {}) || {}) };
}

export function saveUi(patch) {
  return write(K.ui, { ...loadUi(), ...patch });
}

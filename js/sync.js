/* ===========================================================
   sync.js — Firebase Realtime Database 동기화 (REST)
   · 구조: /todo/<syncId>/calendar.json  ← 레이카가 올리는 14일치 일정(암호문)
           /todo/<syncId>/todos.json     ← 이 앱이 쓰는 할 일(암호문)
   · 열쇠는 링크의 #k= 에만 있고 서버로 전송되지 않는다
   =========================================================== */

import { seal, unseal } from './crypto.js';

const RTDB = 'https://pickle-office-c7e87-default-rtdb.firebaseio.com';
const TIMEOUT = 15000;

export const base = (syncId) => `${RTDB}/todo/${encodeURIComponent(syncId)}`;

/** 배포 주소 + ?sync=…#k= 형태의 링크 */
export function linkFor(baseUrl, syncId, key) {
  const u = baseUrl.split('#')[0].split('?')[0];
  return `${u}?sync=${encodeURIComponent(syncId)}#k=${key}`;
}

async function req(url, opts = {}, timeout = TIMEOUT) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, { cache: 'no-store', ...opts, signal: ctrl.signal });
    if (!res.ok) {
      const err = new Error(`동기화 서버 오류 (${res.status})`);
      err.status = res.status;
      throw err;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  } finally {
    clearTimeout(timer);
  }
}

const put = (body) => ({
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

function keyError() {
  const e = new Error('열쇠가 맞지 않아요');
  e.code = 'key';
  return e;
}

/** 캘린더 스냅샷 · 없으면 null · 열쇠가 틀리면 code:'key' */
export async function fetchCalendar(cfg) {
  const box = await req(`${base(cfg.syncId)}/calendar.json`);
  if (!box) return null;
  const data = await unseal(cfg.key, box);
  if (!data) throw keyError();
  return data;
}

/** 할 일 목록 · 없으면 null · 열쇠가 틀리면 code:'key' */
export async function fetchTodos(cfg) {
  const box = await req(`${base(cfg.syncId)}/todos.json`);
  if (!box) return null;
  const data = await unseal(cfg.key, box);
  if (!data) throw keyError();
  return data;
}

/** 할 일 목록 올리기 — 매번 새 IV */
export async function pushTodos(cfg, payload) {
  const box = await seal(cfg.key, payload);
  await req(`${base(cfg.syncId)}/todos.json`, put(box));
  return true;
}

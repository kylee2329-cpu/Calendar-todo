#!/usr/bin/env python3
"""push_calendar.py — 구글 캘린더 14일 일정을 암호화해 Firebase RTDB 로 올린다

  · gog calendar events (JSON) → 정규화 → AES-256-GCM 암호문 {v:2, iv, ct}
  · 저장 위치: https://pickle-office-c7e87-default-rtdb.firebaseio.com/todo/<syncId>/calendar.json
  · 열쇠는 앱 링크의 #k= 에만 있고 서버에는 암호문만 남는다

사용 예
  # 새 동기화 방 만들기 (syncId·열쇠·링크 출력)
  python3 tools/push_calendar.py --new --base-url https://kylee2329-cpu.github.io/calendar-todo/

  # 설정 파일로 올리기
  python3 tools/push_calendar.py --config state/sync.json

  # 직접 지정
  python3 tools/push_calendar.py --sync-id todo_xxx --key <base64url> --days 14

  # 저장한 gog JSON 으로 오프라인 생성/검사
  python3 tools/push_calendar.py --in scratch/cal.json --out build/calendar.json --dry-run

  # 방 지우기 (검증용 테스트 경로 정리)
  python3 tools/push_calendar.py --sync-id todo_test --delete
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import secrets
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

RTDB = "https://pickle-office-c7e87-default-rtdb.firebaseio.com"
KST = timezone(timedelta(hours=9))
ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"  # 헷갈리는 l/o/0/1 제외
DEFAULT_ACCOUNT = "kylee2329@gmail.com"
TZ_NAME = "Asia/Seoul"


# ───────── 인코딩 ─────────
def b64url(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def b64url_decode(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def new_key() -> str:
    return b64url(secrets.token_bytes(32))


def new_sync_id() -> str:
    return "todo_" + "".join(secrets.choice(ALPHABET) for _ in range(20))


# ───────── gog 호출 ─────────
def run_gog(args: list[str], account: str) -> dict:
    cmd = ["gog", "--readonly", "--account", account] + args + ["--json"]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    out = proc.stdout or ""
    idx = out.find("{")
    if idx < 0:
        raise RuntimeError(f"gog 응답에서 JSON 을 찾지 못했습니다: {out[:200]}{proc.stderr[:200]}")
    data, _ = json.JSONDecoder().raw_decode(out[idx:])
    if not data.get("ok"):
        raise RuntimeError(f"gog 실패: {data.get('code')} {data.get('message')}")
    d_data = data.get("data", {})
    saved_to = d_data.get("saved_to")
    if saved_to and os.path.exists(saved_to):
        try:
            with open(saved_to, encoding="utf-8") as f:
                full_doc = json.load(f)
                return full_doc.get("data", d_data)
        except Exception as exc:
            print(f"[warn] saved_to 로드 실패({saved_to}): {exc}", file=sys.stderr)
    return d_data


def to_kst(value: str) -> str:
    """RFC3339 → Asia/Seoul(+09:00) 표기. 날짜만 있으면 그대로."""
    if not value:
        return value
    if len(value) <= 10:
        return value
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return value
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=KST)
    return dt.astimezone(KST).isoformat()


def normalize(events: list[dict], calendars: dict[str, dict], start: str, end: str, account: str) -> dict:
    out = []
    seen = set()
    for e in events:
        if (e.get("status") or "confirmed") == "cancelled":
            continue
        cid = e.get("CalendarID") or account
        eid = e.get("id") or e.get("iCalUID")
        if not eid:
            continue
        key = f"{cid}:{eid}"
        if key in seen:
            continue
        seen.add(key)
        s = e.get("start") or {}
        en = e.get("end") or {}
        all_day = "date" in s and "dateTime" not in s
        start_v = s.get("date") or s.get("dateTime") or ""
        end_v = en.get("date") or en.get("dateTime") or ""
        if not start_v:
            continue
        out.append({
            "id": eid,
            "cid": cid,
            "title": e.get("summary") or "(제목 없음)",
            "start": start_v if all_day else to_kst(start_v),
            "end": end_v if all_day else to_kst(end_v),
            "allDay": all_day,
            "location": e.get("location") or "",
            "link": e.get("htmlLink") or "",
        })
    out.sort(key=lambda x: (x["start"], x["title"]))
    return {
        "app": "calendar-todo",
        "v": 1,
        "pushedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "account": account,
        "range": {"start": start, "end": end},
        "calendars": calendars,
        "events": out,
    }


def fetch_snapshot(account: str, days: int, start: str | None, end: str | None) -> dict:
    if start and end:
        data = run_gog(["calendar", "events", "--all", "--all-pages", "--from", start, "--to", end], account)
    else:
        data = run_gog(["calendar", "events", "--all", "--all-pages", "--days", str(days)], account)
    events = data.get("events") or []

    cals: dict[str, dict] = {}
    try:
        cdata = run_gog(["calendar", "calendars"], account)
        for c in cdata.get("calendars") or []:
            cals[c.get("id")] = {
                "summary": c.get("summaryOverride") or c.get("summary") or c.get("id"),
                "color": c.get("backgroundColor") or "#2563eb",
            }
    except Exception as exc:  # 색상은 없어도 동작한다
        print(f"[warn] 캘린더 목록을 읽지 못했습니다: {exc}", file=sys.stderr)

    today = datetime.now(KST).date()
    rng_start = start or today.isoformat()
    rng_end = end or (today + timedelta(days=days - 1)).isoformat()
    return normalize(events, cals, rng_start, rng_end, account)


# ───────── 암호화 ─────────
def seal(key_b64: str, value: dict) -> dict:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    raw = b64url_decode(key_b64)
    if len(raw) != 32:
        raise SystemExit("열쇠는 base64url 32바이트(43자)여야 합니다")
    iv = os.urandom(12)
    pt = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
    ct = AESGCM(raw).encrypt(iv, pt, None)
    return {"v": 2, "iv": b64url(iv), "ct": b64url(ct)}


# ───────── Firebase ─────────
def fb_request(url: str, method: str, body: dict | None = None) -> str:
    data = json.dumps(body, ensure_ascii=False).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    if data:
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=30) as res:
        return res.read().decode()


def push_calendar(sync_id: str, key: str, snapshot: dict) -> str:
    url = f"{RTDB}/todo/{sync_id}/calendar.json"
    fb_request(url, "PUT", seal(key, snapshot))
    return url


def delete_room(sync_id: str) -> str:
    url = f"{RTDB}/todo/{sync_id}.json"
    fb_request(url, "DELETE")
    return url


def link_for(base_url: str, sync_id: str, key: str) -> str:
    base = base_url.split("#")[0].split("?")[0]
    last = base.rstrip("/").rsplit("/", 1)[-1]
    if not base.endswith("/") and "." not in last:
        base += "/"
    return f"{base}?sync={sync_id}#k={key}"


# ───────── main ─────────
def main() -> int:
    ap = argparse.ArgumentParser(description="구글 캘린더 14일 일정을 암호화해 Firebase 로 올립니다")
    ap.add_argument("--sync-id", help="동기화 방 id (예: todo_abc…)")
    ap.add_argument("--key", help="base64url 32바이트 열쇠")
    ap.add_argument("--config", help="syncId/key/account/baseUrl 이 담긴 JSON 파일")
    ap.add_argument("--account", default=None, help="구글 계정 (기본 kylee2329@gmail.com)")
    ap.add_argument("--days", type=int, default=14, help="오늘부터 며칠치 (기본 14)")
    ap.add_argument("--from", dest="start", help="시작일 YYYY-MM-DD")
    ap.add_argument("--to", dest="end", help="종료일 YYYY-MM-DD (포함)")
    ap.add_argument("--in", dest="infile", help="gog events JSON 이 저장된 파일 (gog 호출 생략)")
    ap.add_argument("--out", dest="outfile", help="정규화 스냅샷(평문)을 저장할 경로 — 로컬 확인용")
    ap.add_argument("--base-url", default="https://kylee2329-cpu.github.io/calendar-todo/", help="앱 주소(링크 출력용)")
    ap.add_argument("--new", action="store_true", help="새 syncId·열쇠를 만들어 출력")
    ap.add_argument("--delete", action="store_true", help="해당 방을 삭제")
    ap.add_argument("--dry-run", action="store_true", help="올리지 않고 결과만 확인")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    cfg = {}
    if args.config:
        p = Path(args.config)
        if p.exists():
            cfg = json.loads(p.read_text(encoding="utf-8"))
        else:
            print(f"[warn] 설정 파일이 없습니다: {p}", file=sys.stderr)

    sync_id = args.sync_id or cfg.get("syncId")
    key = args.key or cfg.get("key")
    account = args.account or cfg.get("account") or DEFAULT_ACCOUNT
    base_url = args.base_url or cfg.get("baseUrl") or "https://kylee2329-cpu.github.io/calendar-todo/"

    if args.new:
        sync_id, key = new_sync_id(), new_key()
        print(json.dumps({"syncId": sync_id, "key": key, "link": link_for(base_url, sync_id, key)}, ensure_ascii=False, indent=2))
        if not (args.infile or args.dry_run):
            pass  # 이어서 바로 올린다

    if args.delete:
        if not sync_id:
            raise SystemExit("--delete 에는 --sync-id 또는 --config 가 필요합니다")
        url = delete_room(sync_id)
        print(f"deleted: {url}")
        return 0

    if not sync_id or not key:
        raise SystemExit("--sync-id 와 --key (또는 --config) 가 필요합니다")

    if args.infile:
        raw = Path(args.infile).read_text(encoding="utf-8")
        idx = raw.find("{")
        payload, _ = json.JSONDecoder().raw_decode(raw[idx:])
        data = payload.get("data", payload)
        events = data.get("events") or []
        today = datetime.now(KST).date()
        snapshot = normalize(
            events,
            data.get("calendars") or {},
            args.start or today.isoformat(),
            args.end or (today + timedelta(days=args.days - 1)).isoformat(),
            account,
        )
    else:
        snapshot = fetch_snapshot(account, args.days, args.start, args.end)

    if args.outfile:
        out = Path(args.outfile)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")

    summary = {
        "syncId": sync_id,
        "events": len(snapshot["events"]),
        "range": snapshot["range"],
        "pushedAt": snapshot["pushedAt"],
        "link": link_for(base_url, sync_id, key),
    }

    if args.dry_run:
        summary["pushed"] = False
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0

    url = push_calendar(sync_id, key, snapshot)
    summary["pushed"] = True
    summary["url"] = url
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except urllib.error.HTTPError as e:
        print(f"[error] Firebase HTTP {e.code}: {e.read()[:200]!r}", file=sys.stderr)
        sys.exit(1)
    except urllib.error.URLError as e:
        print(f"[error] 네트워크: {e.reason}", file=sys.stderr)
        sys.exit(1)

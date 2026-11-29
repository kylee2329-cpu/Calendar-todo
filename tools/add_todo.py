#!/usr/bin/env python3
"""add_todo.py — Calendar-todo Firebase 암호화 할 일 목록에 새 할 일을 추가한다."""

from __future__ import annotations

import argparse
import base64
import datetime
import json
import os
import re
import secrets
import time
import urllib.request
from pathlib import Path

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

RTDB = "https://pickle-office-c7e87-default-rtdb.firebaseio.com"

FREQS = ("daily", "weekdays", "weekly", "monthly")
TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def parse_days(s: str | None) -> list[int]:
    """'1,3,5' → [1, 3, 5] · 범위 밖은 버린다"""
    if not s:
        return []
    out = set()
    for part in s.replace(" ", "").split(","):
        if not part:
            continue
        try:
            d = int(part)
        except ValueError:
            raise SystemExit(f"--repeat-days: 요일은 0~6 숫자로 (받은 값: {part})")
        if 0 <= d <= 6:
            out.add(d)
    return sorted(out)


def b64url(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def b64url_decode(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def seal(key_b64: str, value: dict) -> dict:
    raw = b64url_decode(key_b64)
    iv = os.urandom(12)
    pt = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()
    ct = AESGCM(raw).encrypt(iv, pt, None)
    return {"v": 2, "iv": b64url(iv), "ct": b64url(ct)}


def unseal(key_b64: str, box: dict) -> dict:
    raw = b64url_decode(key_b64)
    iv = b64url_decode(box["iv"])
    ct = b64url_decode(box["ct"])
    pt = AESGCM(raw).decrypt(iv, ct, None)
    return json.loads(pt.decode())


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=str(Path(__file__).resolve().parent.parent / "state" / "sync.json"),
                    help="동기화 설정(기본: 이 저장소의 state/sync.json)")
    ap.add_argument("--text", required=True)
    ap.add_argument("--date", default=None, help="YYYY-MM-DD or omitted")
    ap.add_argument("--time", default=None, help="HH:MM (선택)")
    ap.add_argument("--repeat", default=None, choices=FREQS, help="daily|weekdays|weekly|monthly")
    ap.add_argument("--repeat-days", default=None, help="weekly 일 때 요일 0~6, 쉼표 구분 (0=일)")
    ap.add_argument("--memo", default="")
    ap.add_argument("--important", action="store_true")
    args = ap.parse_args()

    if args.date and not DATE_RE.match(args.date):
        raise SystemExit(f"--date: YYYY-MM-DD 형식으로 (받은 값: {args.date})")
    if args.time and not TIME_RE.match(args.time):
        raise SystemExit(f"--time: HH:MM 형식으로 (받은 값: {args.time})")

    repeat = None
    if args.repeat:
        days = parse_days(args.repeat_days) if args.repeat == "weekly" else []
        repeat = {"freq": args.repeat, "days": days}

    date = args.date
    if repeat and not date:
        date = time.strftime("%Y-%m-%d", time.localtime())

    if repeat and repeat["freq"] == "weekly" and not repeat["days"]:
        # 시작일(없으면 오늘)의 요일 · 0=일 … 6=토
        y, m, d = (int(x) for x in date.split("-"))
        repeat["days"] = [(datetime.date(y, m, d).weekday() + 1) % 7]

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    sync_id, key = cfg["syncId"], cfg["key"]
    url = f"{RTDB}/todo/{sync_id}/todos.json"

    with urllib.request.urlopen(urllib.request.Request(url, method="GET"), timeout=20) as res:
        raw = res.read().decode().strip()

    if raw and raw != "null":
        box = json.loads(raw)
        payload = unseal(key, box)
        items = payload.get("items", []) if isinstance(payload, dict) else []
    else:
        items = []

    now_ms = int(time.time() * 1000)
    new_item = {
        "id": "nm_" + secrets.token_hex(6),
        "text": args.text[:200],
        "date": date,
        "time": args.time or None,
        "repeat": repeat,
        "doneDates": {},
        "important": bool(args.important),
        "memo": args.memo[:1000],
        "done": False,
        "createdAt": now_ms,
        "updatedAt": now_ms,
        "doneAt": None,
        "deleted": False,
    }
    items.insert(0, new_item)
    updated_payload = {"v": 1, "updatedAt": now_ms, "items": items}
    sealed = seal(key, updated_payload)
    data = json.dumps(sealed, ensure_ascii=False).encode()
    req = urllib.request.Request(url, data=data, method="PUT")
    req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, timeout=20) as res:
        res.read()

    print(json.dumps({"added": True, "id": new_item["id"], "text": new_item["text"],
                      "date": new_item["date"], "time": new_item["time"], "repeat": new_item["repeat"]},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

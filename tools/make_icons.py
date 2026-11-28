#!/usr/bin/env python3
"""make_icons.py — 캘린더 투두 앱 아이콘 생성 (PIL)

파란 그라데이션 바탕 위에 흰 달력 카드 + 체크 표시.
실행: python3 tools/make_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "assets"
S = 1024  # 작업 해상도 (마지막에 축소)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(size, c1=(59, 130, 246), c2=(99, 102, 241)):
    img = Image.new("RGB", (size, size), c1)
    d = ImageDraw.Draw(img)
    for y in range(size):
        t = y / max(1, size - 1)
        # 대각선 느낌을 주려고 x 방향으로도 살짝 섞는다
        d.line([(0, y), (size, y)], fill=lerp(c1, c2, t))
    return img


def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def draw_icon(size, pad_ratio=0.0, radius_ratio=0.225, transparent_bg=False):
    """pad_ratio: maskable 용 안전 여백 비율."""
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    inner = int(S * (1 - 2 * pad_ratio))
    off = (S - inner) // 2

    bg = gradient(inner).convert("RGBA")
    if not transparent_bg:
        bg.putalpha(rounded_mask(inner, int(inner * radius_ratio)))
    base.alpha_composite(bg, (off, off))

    d = ImageDraw.Draw(base)
    u = inner / 100.0  # 100 단위 격자

    def X(v):
        return off + v * u

    # 달력 카드 (흰색)
    card = [X(22), X(26), X(78), X(80)]
    d.rounded_rectangle(card, radius=int(12 * u), fill=(255, 255, 255, 245))

    # 카드 상단 띠 (진한 파랑)
    band = [X(22), X(26), X(78), X(42)]
    d.rounded_rectangle(band, radius=int(12 * u), fill=(37, 99, 235, 255))
    d.rectangle([X(22), X(36), X(78), X(42)], fill=(37, 99, 235, 255))

    # 고리 두 개
    for x in (38, 62):
        d.rounded_rectangle([X(x - 3), X(20), X(x + 3), X(32)], radius=int(3 * u), fill=(30, 58, 138, 255))

    # 날짜 점 세 개
    for i, x in enumerate((34, 50, 66)):
        r = 2.4 * u
        d.ellipse([X(x) - r, X(53) - r, X(x) + r, X(53) + r], fill=(191, 219, 254, 255))
    for i, x in enumerate((34, 50, 66)):
        r = 2.4 * u
        d.ellipse([X(x) - r, X(63) - r, X(x) + r, X(63) + r], fill=(219, 234, 254, 255))

    # 체크 표시 (카드 위)
    d.line(
        [X(38), X(60), X(45), X(68), X(63), X(46)],
        fill=(22, 163, 74, 255),
        width=int(6.2 * u),
        joint="curve",
    )

    return base.resize((size, size), Image.LANCZOS)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    specs = [
        ("icon-192.png", 192, 0.0, 0.225),
        ("icon-512.png", 512, 0.0, 0.225),
        ("icon-180.png", 180, 0.0, 0.225),
        ("icon-maskable-512.png", 512, 0.10, 0.30),
        ("favicon.png", 64, 0.0, 0.225),
    ]
    for name, px, pad, rad in specs:
        img = draw_icon(px, pad_ratio=pad, radius_ratio=rad)
        img.save(OUT / name)
        print(f"{name}: {img.size[0]}x{img.size[1]}")


if __name__ == "__main__":
    main()

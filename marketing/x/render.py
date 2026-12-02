"""
Render X post images for @Revluma and @SplendorBen.

House look: white (or black) card, black ink, one blue (#2563eb), Schibsted
Grotesk headlines, Instrument Sans body, the Revluma bird in the footer.

    python3 marketing/x/render.py marketing/x/days/day01.py

Each day file defines POSTS (see days/day01.py). Images go to
marketing/x/out/<day>/ (git-ignored) and a posting sheet is written next to
them. Fonts: the variable woff2 files from Frontend/Landing/node_modules
(@fontsource-variable), converted to TTF on first run.
"""
from __future__ import annotations

import importlib.util
import os
import re
import sys
import unicodedata
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
FONT_DIR = HERE / "out" / "_fonts"
ICON = ROOT / "Frontend/assets/images/Revluma-icon.png"

W = H = 1200
PAD = 96
BLUE = (37, 99, 235)
BLUE_ON_DARK = (110, 150, 255)
INK = (10, 10, 10)
SOFT = (70, 70, 70)
MUTED = (120, 120, 120)
LINE = (231, 231, 231)
WHITE = (255, 255, 255)

ACCOUNTS = {
    "brand": {"name": "Revluma", "sub": "@Revluma"},
    "founder": {"name": "Splendor Benjamin", "sub": "@SplendorBen  ·  Founder, Revluma"},
}


# ---------------------------------------------------------------- fonts

def _ensure_fonts() -> dict[str, Path]:
    FONT_DIR.mkdir(parents=True, exist_ok=True)
    src = ROOT / "Frontend/Landing/node_modules/@fontsource-variable"
    files = {
        "head": ("schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2", "schibsted.ttf"),
        "body": ("instrument-sans/files/instrument-sans-latin-wght-normal.woff2", "instrument.ttf"),
    }
    out = {}
    for key, (woff, ttf) in files.items():
        dst = FONT_DIR / ttf
        if not dst.exists():
            from fontTools.ttLib import TTFont  # pip install fonttools brotli

            if not (src / woff).exists():
                sys.exit("Run `npm ci` in Frontend/Landing first (needs @fontsource-variable fonts).")
            t = TTFont(src / woff)
            t.flavor = None
            t.save(dst)
        out[key] = dst
    out["mono"] = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf")
    out["mono_bold"] = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf")
    return out


FONTS = _ensure_fonts()
_cache: dict = {}


def font(kind: str, size: int, weight: int | None = None) -> ImageFont.FreeTypeFont:
    key = (kind, size, weight)
    if key not in _cache:
        f = ImageFont.truetype(str(FONTS[kind]), size)
        if weight is not None:
            try:
                f.set_variation_by_axes([weight])
            except Exception:
                pass
        _cache[key] = f
    return _cache[key]


def H_(size, w=800):
    return font("head", size, w)


def B_(size, w=500):
    return font("body", size, w)


# ---------------------------------------------------------------- text helpers

def wrap(draw, text, fnt, max_w):
    lines = []
    for para in text.split("\n"):
        words = para.split(" ")
        cur = ""
        for w in words:
            trial = (cur + " " + w).strip()
            if draw.textlength(trial, font=fnt) <= max_w or not cur:
                cur = trial
            else:
                lines.append(cur)
                cur = w
        lines.append(cur)
    return lines


def fit(draw, text, maker, max_w, max_h, start, stop=28, lh=1.12):
    """Largest font size (from `start` down) at which `text` fits the box."""
    size = start
    while size >= stop:
        f = maker(size)
        lines = wrap(draw, text, f, max_w)
        height = int(len(lines) * size * lh)
        if height <= max_h:
            return f, lines, size
        size -= 2
    f = maker(stop)
    return f, wrap(draw, text, f, max_w), stop


def draw_lines(draw, xy, lines, fnt, size, fill, lh=1.12, highlight=None, hl_fill=None):
    """Draw wrapped lines. Words of `highlight` are drawn in `hl_fill`, even across a wrap."""
    x, y = xy
    hl_words = set(highlight.split()) if (highlight and hl_fill) else set()
    space = draw.textlength(" ", font=fnt)
    for line in lines:
        if hl_words:
            cx = x
            for word in line.split(" "):
                draw.text((cx, y), word, font=fnt, fill=hl_fill if word in hl_words else fill)
                cx += draw.textlength(word, font=fnt) + space
        else:
            draw.text((x, y), line, font=fnt, fill=fill)
        y += int(size * lh)
    return y


# ---------------------------------------------------------------- frame

def canvas(dark=False, size=(W, H)):
    im = Image.new("RGB", size, INK if dark else WHITE)
    return im, ImageDraw.Draw(im)


def footer(im, draw, account, dark=False, y=None):
    acc = ACCOUNTS[account]
    y = y or H - PAD - 56
    icon = Image.open(ICON).convert("RGBA").resize((60, 60), Image.LANCZOS)
    if dark:  # put the bird on a white chip so the blue reads on black
        chip = Image.new("RGBA", (60, 60), (255, 255, 255, 255))
        mask = Image.new("L", (60, 60), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, 59, 59), radius=14, fill=255)
        chip.alpha_composite(icon)
        im.paste(chip, (PAD, y - 2), mask)
    else:
        im.paste(icon, (PAD - 6, y - 2), icon)
    tx = PAD + 74
    draw.text((tx, y), acc["name"], font=H_(30, 800), fill=WHITE if dark else INK)
    draw.text((tx, y + 36), acc["sub"], font=B_(24, 500), fill=(170, 170, 170) if dark else MUTED)


def eyebrow(draw, text, dark=False, y=PAD):
    draw.text((PAD, y), text.upper(), font=B_(26, 700), fill=BLUE_ON_DARK if dark else BLUE)
    return y + 58


def save(im, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "PNG", optimize=True)
    return path


# ---------------------------------------------------------------- card types

def card_statement(c, account, path):
    """Big headline, optional sub line, centred. c: eyebrow, title, sub, highlight, dark"""
    dark = c.get("dark", False)
    im, d = canvas(dark)
    top = eyebrow(d, c.get("eyebrow", ""), dark) if c.get("eyebrow") else PAD
    bottom = H - PAD - 120
    sub = c.get("sub")
    f, lines, size = fit(d, c["title"], lambda s: H_(s, 850), W - 2 * PAD, 520, 112, lh=1.06)
    t_h = int(len(lines) * size * 1.06)
    s_h = 0
    if sub:
        fs, sl, ss = fit(d, sub, lambda s: B_(s, 500), W - 2 * PAD, 200, 42, lh=1.35)
        s_h = 34 + int(len(sl) * ss * 1.35)
    y = top + max(0, (bottom - top - t_h - s_h) // 2)
    y = draw_lines(d, (PAD, y), lines, f, size, WHITE if dark else INK, lh=1.06,
                   highlight=c.get("highlight"), hl_fill=BLUE_ON_DARK if dark else BLUE)
    if sub:
        draw_lines(d, (PAD, y + 34), sl, fs, ss, (200, 200, 200) if dark else SOFT, lh=1.35)
    footer(im, d, account, dark)
    return save(im, path)


def card_list(c, account, path):
    """Title + numbered items. c: eyebrow, title, items, dark"""
    dark = c.get("dark", False)
    im, d = canvas(dark)
    y = eyebrow(d, c.get("eyebrow", ""), dark) if c.get("eyebrow") else PAD
    f, lines, size = fit(d, c["title"], lambda s: H_(s, 850), W - 2 * PAD, 260, 76, lh=1.06)
    y = draw_lines(d, (PAD, y), lines, f, size, WHITE if dark else INK, lh=1.06) + 34
    items = c["items"]
    avail = H - y - PAD - 150
    per = avail // len(items)
    for i, item in enumerate(items, 1):
        d.line((PAD, y, W - PAD, y), fill=(40, 40, 40) if dark else LINE, width=2)
        num = f"{i:02d}"
        d.text((PAD, y + 22), num, font=H_(34, 800), fill=BLUE_ON_DARK if dark else BLUE)
        fi, li, si = fit(d, item, lambda s: B_(s, 600), W - 2 * PAD - 90, per - 40, 40, 24, lh=1.28)
        draw_lines(d, (PAD + 90, y + 20), li, fi, si, WHITE if dark else INK, lh=1.28)
        y += per
    footer(im, d, account, dark)
    return save(im, path)


def card_quote(c, account, path):
    """A quote, then a line under it, centred in the card. c: eyebrow, quote, note, dark"""
    dark = c.get("dark", False)
    im, d = canvas(dark)
    top = eyebrow(d, c.get("eyebrow", ""), dark) if c.get("eyebrow") else PAD
    bottom = H - PAD - 120
    f, lines, size = fit(d, c["quote"], lambda s: H_(s, 850), W - 2 * PAD, 440, 150, lh=1.06)
    q_h = int(len(lines) * size * 1.06)
    fn = ln = None
    n_h = 0
    if c.get("note"):
        fn, ln, sn = fit(d, c["note"], lambda s: B_(s, 500), W - 2 * PAD, 240, 42, lh=1.35)
        n_h = 44 + int(len(ln) * sn * 1.35)
    mark_h = 130
    block = mark_h + q_h + n_h
    y = top + max(0, (bottom - top - block) // 2)
    d.text((PAD - 8, y - 40), "\u201c", font=H_(220, 900), fill=BLUE_ON_DARK if dark else BLUE)
    y += mark_h
    y = draw_lines(d, (PAD, y), lines, f, size, WHITE if dark else INK, lh=1.06)
    if fn:
        draw_lines(d, (PAD, y + 44), ln, fn, sn, (200, 200, 200) if dark else SOFT, lh=1.35)
    footer(im, d, account, dark)
    return save(im, path)


def card_stats(c, account, path):
    """Title + 2x2 grid of numbers. c: eyebrow, title, stats [(num, label)], dark"""
    dark = c.get("dark", False)
    im, d = canvas(dark)
    y = eyebrow(d, c.get("eyebrow", ""), dark) if c.get("eyebrow") else PAD
    f, lines, size = fit(d, c["title"], lambda s: H_(s, 850), W - 2 * PAD, 230, 80, lh=1.06)
    y = draw_lines(d, (PAD, y), lines, f, size, WHITE if dark else INK, lh=1.06) + 40
    stats = c["stats"]
    cols = 2
    cw = (W - 2 * PAD - 32) // cols
    rows = (len(stats) + 1) // cols
    ch = (H - y - PAD - 160) // rows
    for i, (num, label) in enumerate(stats):
        cx = PAD + (i % cols) * (cw + 32)
        cy = y + (i // cols) * ch
        d.rounded_rectangle((cx, cy, cx + cw, cy + ch - 28), radius=28,
                            outline=(50, 50, 50) if dark else LINE, width=2)
        fnum, _, snum = fit(d, num, lambda s: H_(s, 850), cw - 64, 120, 112, 40)
        d.text((cx + 32, cy + 26), num, font=fnum, fill=BLUE_ON_DARK if dark else BLUE)
        fl, ll, sl = fit(d, label, lambda s: B_(s, 600), cw - 64, ch - 28 - snum - 70, 32, 20, lh=1.25)
        draw_lines(d, (cx + 32, cy + 40 + snum), ll, fl, sl, WHITE if dark else INK, lh=1.25)
    footer(im, d, account, dark)
    return save(im, path)


def card_code(c, account, path):
    """Code on a black panel sized to the code. c: eyebrow, title, filename, code, hl"""
    im, d = canvas(False)
    top = eyebrow(d, c.get("eyebrow", ""))
    f, lines, size = fit(d, c["title"], lambda s: H_(s, 850), W - 2 * PAD, 200, 84, lh=1.06)
    code_lines = c["code"].split("\n")
    longest = max(code_lines, key=len)
    cs = 36
    while cs > 14 and d.textlength(longest, font=font("mono", cs)) > (W - 2 * PAD - 72):
        cs -= 1
    step = int(cs * 1.5)
    panel_h = 90 + len(code_lines) * step + 40
    title_h = int(len(lines) * size * 1.06)
    bottom = H - PAD - 120
    block = title_h + 36 + panel_h
    y = top + max(0, (bottom - top - block) // 2)
    y = draw_lines(d, (PAD, y), lines, f, size, INK, lh=1.06) + 36
    d.rounded_rectangle((PAD, y, W - PAD, y + panel_h), radius=26, fill=INK)
    d.text((PAD + 36, y + 28), c.get("filename", ""), font=font("mono", 22), fill=(150, 150, 150))
    for i, col in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse((W - PAD - 120 + i * 30, y + 34, W - PAD - 104 + i * 30, y + 50), fill=col)
    cy = y + 90
    hl = c.get("hl")
    for line in code_lines:
        fill = (140, 140, 140) if line.strip().startswith("//") else (235, 235, 235)
        if hl and hl in line:
            d.rectangle((PAD + 22, cy - 7, W - PAD - 22, cy + int(cs * 1.32)), fill=(30, 58, 138))
            fill = WHITE
        d.text((PAD + 36, cy), line, font=font("mono", cs), fill=fill)
        cy += step
    footer(im, d, account)
    return save(im, path)


# Brand marks from Frontend/Landing/src/components/social/SocialIcon.tsx (24px grid).
MARKS = {
    "X": "M18.9 2H22l-6.8 7.8L23 22h-6.2l-4.8-6.3L6.4 22H3.3l7.3-8.3L1 2h6.3l4.4 5.8L18.9 2Zm-1.1 18h1.7L6.3 3.9H4.5L17.8 20Z",
    "TikTok": "M16.6 2h-3.4v13.4a3 3 0 1 1-3-3c.3 0 .6 0 .9.1V9a6.4 6.4 0 1 0 5.5 6.4V8.6a8 8 0 0 0 4.6 1.5V6.7A4.6 4.6 0 0 1 16.6 2Z",
    "LinkedIn": "M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13ZM7.12 20.45H3.56V9h3.56v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z",
}


def draw_mark(im, name, box, color):
    """Rasterise a 24px-grid SVG mark into box=(x, y, size) with even-odd fill."""
    x0, y0, s = box
    k = 4  # supersample
    mask = Image.new("L", (s * k, s * k), 0)
    md = ImageDraw.Draw(mask)
    sc = s * k / 24
    if name == "Instagram":
        lw = int(2 * sc)
        md.rounded_rectangle((2.75 * sc - lw / 2, 2.75 * sc - lw / 2, 21.25 * sc + lw / 2, 21.25 * sc + lw / 2),
                             radius=int(5.25 * sc + lw / 2), fill=255)
        md.rounded_rectangle((2.75 * sc + lw / 2, 2.75 * sc + lw / 2, 21.25 * sc - lw / 2, 21.25 * sc - lw / 2),
                             radius=int(5.25 * sc - lw / 2), fill=0)
        r1, r0 = 4.25 * sc + lw / 2, 4.25 * sc - lw / 2
        md.ellipse((12 * sc - r1, 12 * sc - r1, 12 * sc + r1, 12 * sc + r1), fill=255)
        md.ellipse((12 * sc - r0, 12 * sc - r0, 12 * sc + r0, 12 * sc + r0), fill=0)
        r = 1.3 * sc
        md.ellipse((17.5 * sc - r, 6.5 * sc - r, 17.5 * sc + r, 6.5 * sc + r), fill=255)
    else:
        from svg.path import Move, parse_path  # pip install svg.path

        path = parse_path(MARKS[name])
        subpaths, cur = [], []
        for seg in path:
            if isinstance(seg, Move):
                if cur:
                    subpaths.append(cur)
                cur = []
                continue
            for i in range(13):
                p = seg.point(i / 12)
                cur.append((p.real * sc, p.imag * sc))
        if cur:
            subpaths.append(cur)
        for poly in subpaths:  # even-odd: XOR each subpath into the mask
            layer = Image.new("L", mask.size, 0)
            ImageDraw.Draw(layer).polygon(poly, fill=255)
            from PIL import ImageChops

            mask = ImageChops.logical_xor(mask.convert("1"), layer.convert("1")).convert("L")
    mask = mask.resize((s, s), Image.LANCZOS)
    im.paste(Image.new("RGB", (s, s), color), (x0, y0), mask)


def card_tiles(c, account, path):
    """The waitlist follow block, drawn as four tiles. c: eyebrow, title, sub"""
    im, d = canvas(False)
    y = eyebrow(d, c.get("eyebrow", ""))
    f, lines, size = fit(d, c["title"], lambda s: H_(s, 850), W - 2 * PAD, 220, 76, lh=1.06)
    y = draw_lines(d, (PAD, y), lines, f, size, INK, lh=1.06) + 40
    # mock card
    card = (PAD, y, W - PAD, y + 470)
    d.rounded_rectangle(card, radius=30, outline=LINE, width=2, fill=(250, 250, 250))
    d.text((PAD + 44, y + 40), "Follow Revluma for daily updates", font=H_(40, 800), fill=INK)
    d.text((PAD + 44, y + 96), "See what we're building while you wait.", font=B_(27, 500), fill=SOFT)
    ty = y + 170
    gap = 18
    inner = W - 2 * PAD - 88
    unit = (inner - 3 * gap) / 4.75
    widths = [unit * 1.75, unit, unit, unit]
    x = PAD + 44
    for name, w in zip(["X", "TikTok", "Instagram", "LinkedIn"], widths):
        w = int(w)
        featured = name == "X"
        d.rounded_rectangle((x, ty, x + w, ty + 200), radius=24,
                            fill=INK if featured else WHITE, outline=None if featured else LINE, width=2)
        ms = 64
        if featured:
            draw_mark(im, name, (x + 34, ty + 68, ms), WHITE)
            d.text((x + 34 + ms + 22, ty + 66), "Follow on X", font=H_(30, 800), fill=WHITE)
            d.text((x + 34 + ms + 22, ty + 104), "Major updates", font=B_(24, 500), fill=(190, 190, 190))
        else:
            draw_mark(im, name, (x + (w - ms) // 2, ty + 68, ms), INK)
        x += w + gap
    if c.get("sub"):
        fs, sl, ss = fit(d, c["sub"], lambda s: B_(s, 500), W - 2 * PAD, 120, 34, lh=1.3)
        draw_lines(d, (PAD, card[3] + 34), sl, fs, ss, SOFT, lh=1.3)
    footer(im, d, account)
    return save(im, path)


def card_form(c, account, path):
    """A drawn mock of a short form: labelled fields and the ink pill button.
    c: eyebrow, title, fields [(label, value)], button, sub"""
    im, d = canvas(False)
    y = eyebrow(d, c.get("eyebrow", ""))
    f, lines, size = fit(d, c["title"], lambda s: H_(s, 850), W - 2 * PAD, 220, 80, lh=1.06)
    y = draw_lines(d, (PAD, y), lines, f, size, INK, lh=1.06, highlight=c.get("highlight"), hl_fill=BLUE) + 40
    fields = c["fields"]
    card_h = 64 + len(fields) * 132 + 120
    d.rounded_rectangle((PAD, y, W - PAD, y + card_h), radius=30, outline=LINE, width=2, fill=(250, 250, 250))
    fy = y + 44
    for label, value in fields:
        d.text((PAD + 44, fy), label, font=B_(26, 650), fill=INK)
        box = (PAD + 44, fy + 40, W - PAD - 44, fy + 108)
        d.rounded_rectangle(box, radius=16, outline=(210, 210, 210), width=2, fill=WHITE)
        d.text((box[0] + 24, box[1] + 18), value, font=B_(28, 500), fill=SOFT)
        fy += 132
    label = c.get("button", "Join the waitlist")
    bf = H_(30, 800)
    bw = int(d.textlength(label, font=bf)) + 64 + 56
    bx, by = W - PAD - 44 - bw, fy + 8
    d.rounded_rectangle((bx, by, bx + bw, by + 76), radius=38, fill=INK)
    d.text((bx + 32, by + 20), label, font=bf, fill=WHITE)
    cx, cy = bx + bw - 50, by + 38
    d.ellipse((cx - 22, cy - 22, cx + 22, cy + 22), fill=WHITE)
    d.line((cx - 9, cy, cx + 9, cy), fill=INK, width=4)
    d.line((cx + 2, cy - 7, cx + 9, cy), fill=INK, width=4)
    d.line((cx + 2, cy + 7, cx + 9, cy), fill=INK, width=4)
    if c.get("aside"):
        d.text((PAD + 44, by + 22), c["aside"], font=B_(25, 500), fill=MUTED)
    if c.get("sub"):
        fs, sl, ss = fit(d, c["sub"], lambda s: B_(s, 500), W - 2 * PAD, 110, 32, lh=1.3)
        draw_lines(d, (PAD, y + card_h + 30), sl, fs, ss, SOFT, lh=1.3)
    footer(im, d, account)
    return save(im, path)


def leak_block(d, c, x0, y0, width, bottom, dark=False, bh=290, title_size=78, text_size=38):
    """Shared body of a "leak" card or slide: title, two boxes (what the shopper
    expects -> what they get), then why it costs sales and the fix.
    c: title, a_label, a_value, b_label, b_value, cost, fix"""
    ink = WHITE if dark else INK
    soft = (200, 200, 200) if dark else SOFT
    accent = BLUE_ON_DARK if dark else BLUE
    line = (50, 50, 50) if dark else LINE
    f, lines, size = fit(d, c["title"], lambda s: H_(s, 850), width, 250 * title_size // 78, title_size, lh=1.06)
    y = draw_lines(d, (x0, y0), lines, f, size, ink, lh=1.06) + 44
    gap = 84
    bw = (width - gap) // 2
    for k, (label, value, col) in enumerate(((c["a_label"], c["a_value"], ink), (c["b_label"], c["b_value"], accent))):
        bx = x0 + k * (bw + gap)
        d.rounded_rectangle((bx, y, bx + bw, y + bh), radius=28, outline=accent if k else line, width=4 if k else 2)
        fl, ll, sl = fit(d, label.upper(), lambda s: B_(s, 700), bw - 56, 70, 24, 18, lh=1.2)
        draw_lines(d, (bx + 28, y + 28), ll, fl, sl, soft, lh=1.2)
        start = 96 * bh // 290
        while start > 30 and max(d.textlength(w, font=H_(start, 850)) for w in value.split()) > bw - 56:
            start -= 2
        fv, lv, sv = fit(d, value, lambda s: H_(s, 850), bw - 56, bh - 120, start, 30, lh=1.04)
        vh = int(len(lv) * sv * 1.04)
        draw_lines(d, (bx + 28, y + bh - 34 - vh), lv, fv, sv, col, lh=1.04)
    ax = x0 + bw + gap // 2
    ay = y + bh // 2
    d.line((ax - 26, ay, ax + 22, ay), fill=accent, width=6)
    d.polygon([(ax + 30, ay), (ax + 12, ay - 16), (ax + 12, ay + 16)], fill=accent)
    y += bh + 40
    rest = bottom - y
    fc, lc, sc = fit(d, c["cost"], lambda s: B_(s, 650), width, rest * 0.55, text_size, 22, lh=1.32)
    y = draw_lines(d, (x0, y), lc, fc, sc, ink, lh=1.32)
    if c.get("fix"):
        y += 26
        tag = "THE FIX"
        ft = B_(24, 800)
        d.text((x0, y + 4), tag, font=ft, fill=accent)
        tw = int(d.textlength(tag, font=ft)) + 20
        ff, lf, sf = fit(d, c["fix"], lambda s: B_(s, 500), width - tw, bottom - y, text_size * 32 // 38, 20, lh=1.32)
        y = draw_lines(d, (x0 + tw, y), lf, ff, sf, soft, lh=1.32)
    return y


def card_leak(c, account, path):
    """A real leak found on a live store. c: eyebrow, title, a_label, a_value,
    b_label, b_value, cost, fix, dark"""
    dark = c.get("dark", False)
    im, d = canvas(dark)
    top = eyebrow(d, c.get("eyebrow", ""), dark) if c.get("eyebrow") else PAD
    leak_block(d, c, PAD, top, W - 2 * PAD, H - PAD - 110, dark)
    footer(im, d, account, dark)
    return save(im, path)


def banner(account, title, sub, path):
    """X header image, 1500x500. X overlaps the avatar bottom-left, so text sits right."""
    im = Image.new("RGB", (1500, 500), WHITE)
    d = ImageDraw.Draw(im)
    icon = Image.open(ICON).convert("RGBA").resize((300, 300), Image.LANCZOS)
    im.paste(icon, (1500 - 360, 100), icon)
    x = 470
    f, lines, size = fit(d, title, lambda s: H_(s, 850), 660, 200, 74, lh=1.04)
    y = draw_lines(d, (x, 120), lines, f, size, INK, lh=1.04)
    fs, sl, ss = fit(d, sub, lambda s: B_(s, 500), 680, 120, 28, lh=1.3)
    draw_lines(d, (x, y + 22), sl, fs, ss, SOFT, lh=1.3)
    d.rectangle((0, 494, 1500, 500), fill=BLUE)
    return save(im, path)


CARDS = {
    "statement": card_statement,
    "list": card_list,
    "quote": card_quote,
    "stats": card_stats,
    "code": card_code,
    "tiles": card_tiles,
    "form": card_form,
    "leak": card_leak,
}


# ---------------------------------------------------------------- X length

URL_RE = re.compile(r"(https?://\S+|\b[a-z0-9-]+\.(?:com|co|io|ai|app)(?:/\S*)?)", re.I)


def x_length(text: str) -> int:
    """twitter-text v3 weighting: URLs count 23; most Latin counts 1; emoji and CJK count 2."""
    n = 0
    rest = URL_RE.sub(lambda m: "\x00", text)
    n += rest.count("\x00") * 23
    rest = rest.replace("\x00", "")
    for ch in unicodedata.normalize("NFC", rest):
        cp = ord(ch)
        if cp <= 4351 or 8192 <= cp <= 8205 or 8208 <= cp <= 8223 or 8242 <= cp <= 8247:
            n += 1
        elif 0xFE00 <= cp <= 0xFE0F or cp == 0x200D:
            n += 0
        else:
            n += 2
    return n


# ---------------------------------------------------------------- day runner

def run(day_file: str):
    spec = importlib.util.spec_from_file_location("day", day_file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    day = Path(day_file).stem
    out = HERE / "out" / day
    out.mkdir(parents=True, exist_ok=True)
    problems = []
    md = [f"# {mod.TITLE}\n", mod.INTRO.strip() + "\n"]
    for acc_key, label in (("founder", "@SplendorBen"), ("brand", "@Revluma")):
        md.append(f"\n## {label}\n")
        for i, p in enumerate([p for p in mod.POSTS if p["account"] == acc_key], 1):
            img = None
            if p.get("card"):
                kind = p["card"].pop("type")
                img = CARDS[kind](p["card"], acc_key, out / f"{acc_key}-{i:02d}-{p['slug']}.png")
                p["card"]["type"] = kind
            md.append(f"\n### {label} #{i} · {p['time']} WAT · {p['kind']}\n")
            if img:
                md.append(f"Image: `{img.name}`\n")
            parts = [p["text"]] + p.get("thread", [])
            for j, t in enumerate(parts):
                n = x_length(t)
                if n > 280:
                    problems.append(f"{label} #{i} part {j}: {n} chars")
                head = "Post" if j == 0 else f"Reply {j}"
                md.append(f"\n**{head}** ({n}/280)\n\n```\n{t}\n```\n")
            if p.get("note"):
                md.append(f"\n_{p['note']}_\n")
    for b in getattr(mod, "BANNERS", []):
        banner(b["account"], b["title"], b["sub"], out / f"banner-{b['account']}.png")
    (out / "posting-sheet.md").write_text("".join(md))
    if problems:
        print("OVER 280:\n  " + "\n  ".join(problems))
        sys.exit(1)
    print(f"ok: {len(mod.POSTS)} posts -> {out}")


if __name__ == "__main__":
    run(sys.argv[1])

"""
Link preview images (Open Graph / X cards) for getrevluma.com.

    python3 marketing/og/render_og.py

Writes 1200x630 JPEGs to Frontend/assets/images/og/:
  landing.jpg   for /           (a sample Rev answer: what the product does)
  waitlist.jpg  for /waitlist   (a merchant at work + the 2 field join)
  updates.jpg   for /updates    (the build log)

These are what WhatsApp, LinkedIn, X, Slack, iMessage and email apps show when
someone shares a link. Keep each under ~300 KB (WhatsApp skips big images).
Fonts and house rules come from marketing/x/render.py; the colours are the
landing tokens (Frontend/Landing/tailwind.config.js). Sample data is the
landing page's own labelled sample (Frontend/Landing/src/content.ts).
"""
from __future__ import annotations

import importlib.util
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = ROOT / "Frontend/assets/images/og"

_spec = importlib.util.spec_from_file_location("xrender", ROOT / "marketing/x/render.py")
X = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(X)
H_, B_, fit, draw_lines = X.H_, X.B_, X.fit, X.draw_lines

W, H = 1200, 630
CANVAS = (251, 250, 248)
INK = (12, 10, 29)
INK_SOFT = (63, 61, 78)
MUTED = (110, 108, 122)
FAINT = (163, 161, 174)
LINE = (232, 230, 225)
INDIGO = (43, 19, 207)
INDIGO_DEEP = (31, 6, 172)
INDIGO_WASH = (238, 235, 255)
WHITE = (255, 255, 255)
RED = (190, 40, 30)
ICON = ROOT / "Frontend/assets/images/Revluma-icon.png"


def shadow(im, box, radius, blur=22, offset=(0, 14), alpha=60):
    """Soft drop shadow under a rounded box, like the landing's shadow-float."""
    x0, y0, x1, y1 = box
    pad = blur * 3
    layer = Image.new("RGBA", (x1 - x0 + 2 * pad, y1 - y0 + 2 * pad), (0, 0, 0, 0))
    ImageDraw.Draw(layer).rounded_rectangle((pad, pad, pad + x1 - x0, pad + y1 - y0), radius=radius,
                                            fill=(12, 10, 29, alpha))
    layer = layer.filter(ImageFilter.GaussianBlur(blur))
    im.alpha_composite(layer, (x0 - pad + offset[0], y0 - pad + offset[1]))


def brand(im, d, x, y, size=44, dark=False):
    icon = Image.open(ICON).convert("RGBA").resize((size, size), Image.LANCZOS)
    im.alpha_composite(icon, (x, y))
    d.text((x + size + 12, y + size // 2), "Revluma", font=H_(int(size * 0.72), 800),
           fill=WHITE if dark else INK, anchor="lm")


def pill_button(im, d, x, y, label, h=64):
    """The site's ink pill with the round white arrow chip."""
    f = H_(26, 750)
    tw = int(d.textlength(label, font=f))
    w = 30 + tw + 22 + 44 + 10
    d.rounded_rectangle((x, y, x + w, y + h), radius=h // 2, fill=INK)
    d.text((x + 30, y + h // 2), label, font=f, fill=WHITE, anchor="lm")
    cx, cy, r = x + w - 10 - 22, y + h // 2, 22
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=WHITE)
    d.line((cx - 9, cy, cx + 8, cy), fill=INK, width=4)
    d.line((cx + 1, cy - 7, cx + 8, cy), fill=INK, width=4)
    d.line((cx + 1, cy + 7, cx + 8, cy), fill=INK, width=4)
    return x + w


def headline(d, x, y, lead, accent, max_w, size, accent_fill=INDIGO_DEEP, lh=1.04):
    """Lead lines in ink, then the accent phrase in indigo, like the hero."""
    f = H_(size, 820)
    for line in X.wrap(d, lead, f, max_w):
        d.text((x, y), line, font=f, fill=INK)
        y += int(size * lh)
    for line in X.wrap(d, accent, f, max_w):
        d.text((x, y), line, font=f, fill=accent_fill)
        y += int(size * lh)
    return y


def save(im, name):
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / name
    im.convert("RGB").save(path, "JPEG", quality=86, optimize=True, progressive=True)
    print(f"{path.relative_to(ROOT)}  {path.stat().st_size // 1024} KB")
    return path


# ---------------------------------------------------------------- waitlist

def waitlist():
    im = Image.new("RGBA", (W, H), CANVAS + (255,))
    d = ImageDraw.Draw(im)

    # Photo on the right, fading into the canvas on its left edge.
    pw = 540
    src = Image.open(HERE / "merchant-photo.jpg").convert("RGB")
    crop = src.crop((430, 110, 1200, 110 + int(770 * H / pw)))
    photo = crop.resize((pw, H), Image.LANCZOS)
    # Soften the shelf behind her (shallow depth of field), so made-up bottle
    # labels don't read as text.
    shelf = (428, 40, pw, 390)
    photo.paste(photo.crop(shelf).filter(ImageFilter.GaussianBlur(3.2)), shelf[:2])
    photo = photo.convert("RGBA")
    fade = Image.new("L", (pw, H), 255)
    fd = ImageDraw.Draw(fade)
    for i in range(110):
        fd.line((i, 0, i, H), fill=int(255 * (i / 110) ** 1.6))
    photo.putalpha(fade)
    im.alpha_composite(photo, (W - pw, 0))

    x = 64
    brand(im, d, x, 52)
    d.rounded_rectangle((x, 132, x + 268, 172), radius=20, fill=INDIGO_WASH)
    d.text((x + 18, 152), "FOUNDING MERCHANTS", font=B_(19, 750), fill=INDIGO, anchor="lm")
    y = headline(d, x, 196, "Find out where your store is", "losing revenue.", 600, 62)
    d.text((x, y + 18), "Join the Revluma waitlist in under a minute.", font=B_(27, 600), fill=INK)
    d.text((x, y + 56), "Just your email and your Shopify store.", font=B_(27, 500), fill=MUTED)
    pill_button(im, d, x, H - 64 - 58, "Join the waitlist")

    # A Rev finding floating over the photo: what members will see.
    cx0, cy0, cx1, cy1 = 742, 384, 1150, 572
    shadow(im, (cx0, cy0, cx1, cy1), 22)
    d.rounded_rectangle((cx0, cy0, cx1, cy1), radius=22, fill=WHITE, outline=LINE, width=2)
    d.ellipse((cx0 + 22, cy0 + 24, cx0 + 34, cy0 + 36), fill=RED)
    d.text((cx0 + 46, cy0 + 30), "Rev found a revenue leak", font=B_(19, 750), fill=INK, anchor="lm")
    d.text((cx1 - 22, cy0 + 30), "Sample", font=B_(16, 600), fill=FAINT, anchor="rm")
    f = B_(21, 600)
    d.text((cx0 + 22, cy0 + 62), "Fewer phone checkouts finishing", font=f, fill=INK)
    d.text((cx0 + 22, cy0 + 91), "since Wednesday", font=f, fill=INK)
    d.line((cx0 + 22, cy0 + 132, cx1 - 22, cy0 + 132), fill=LINE, width=2)
    bx, by = cx0 + 22, cy0 + 158
    d.text((bx, by), "48.4%", font=H_(22, 800), fill=MUTED, anchor="lm")
    ax = bx + int(d.textlength("48.4%", font=H_(22, 800))) + 12
    d.line((ax, by, ax + 26, by), fill=MUTED, width=3)
    d.line((ax + 18, by - 6, ax + 26, by), fill=MUTED, width=3)
    d.line((ax + 18, by + 6, ax + 26, by), fill=MUTED, width=3)
    d.text((ax + 38, by), "38.2%", font=H_(22, 800), fill=RED, anchor="lm")
    d.text((cx1 - 22, by), "completed", font=B_(17, 500), fill=MUTED, anchor="rm")
    return save(im, "waitlist.jpg")


# ---------------------------------------------------------------- landing

def landing():
    im = Image.new("RGBA", (W, H), CANVAS + (255,))
    d = ImageDraw.Draw(im)
    # The hero's accent circle, behind the product card.
    d.ellipse((700, 40, 1260, 600), fill=INDIGO_WASH)

    x = 64
    brand(im, d, x, 52)
    y = headline(d, x, 140, "Know where your store is", "losing revenue.", 560, 66)
    fb, lb, sb = fit(d, "Revluma investigates your Shopify data, shows the evidence, and tells you what to fix first.",
                     lambda s: B_(s, 500), 520, 120, 26, lh=1.36)
    y = draw_lines(d, (x, y + 28), lb, fb, sb, INK_SOFT, lh=1.36)
    end = pill_button(im, d, x, H - 64 - 58, "Join the waitlist")
    d.text((end + 22, H - 64 - 29), "For Shopify stores", font=B_(21, 600), fill=MUTED, anchor="lm")

    # Rev answer card (the landing's labelled sample).
    c = (642, 70, 1146, 566)
    shadow(im, c, 26, alpha=70)
    d.rounded_rectangle(c, radius=26, fill=WHITE, outline=LINE, width=2)
    cx0, cy0, cx1, _ = c
    q = "Why did my sales drop last week?"
    fq = B_(20, 600)
    qw = int(d.textlength(q, font=fq)) + 40
    d.rounded_rectangle((cx1 - 26 - qw, cy0 + 26, cx1 - 26, cy0 + 72), radius=23, fill=INK)
    d.text((cx1 - 26 - qw // 2, cy0 + 49), q, font=fq, fill=WHITE, anchor="mm")

    icon = Image.open(ICON).convert("RGBA").resize((34, 34), Image.LANCZOS)
    im.alpha_composite(icon, (cx0 + 26, cy0 + 96))
    d.text((cx0 + 70, cy0 + 113), "Rev", font=H_(21, 800), fill=INK, anchor="lm")
    d.text((cx1 - 26, cy0 + 113), "Sample answer", font=B_(16, 600), fill=FAINT, anchor="rm")
    fa = B_(21, 600)
    ans = "Sales fell 16.1% because fewer phone checkouts were completed, starting Wednesday."
    la = X.wrap(d, ans, fa, cx1 - cx0 - 52)
    yy = cy0 + 146
    for line in la:
        d.text((cx0 + 26, yy), line, font=fa, fill=INK)
        yy += 29

    # Mini bar chart: mobile checkout completion by day, dashed line = week before.
    days = [("Mon", 48.6), ("Tue", 48.1), ("Wed", 34.9), ("Thu", 33.8), ("Fri", 34.2), ("Sat", 33.5), ("Sun", 34.3)]
    gx0, gx1, gy1 = cx0 + 26, cx1 - 26, 566 - 64
    gtop = yy + 62
    d.text((gx0, yy + 22), "Phone checkouts completed", font=B_(16, 650), fill=MUTED, anchor="lm")
    fc = B_(15, 700)
    cw = int(d.textlength("Drops on Wednesday", font=fc)) + 28
    d.rounded_rectangle((gx1 - cw, yy + 8, gx1, yy + 36), radius=14, fill=(254, 236, 234))
    d.text((gx1 - cw / 2, yy + 22), "Drops on Wednesday", font=fc, fill=RED, anchor="mm")
    scale = (gy1 - gtop) / 50
    bw = (gx1 - gx0) / len(days)
    base_y = gy1 - 48.4 * scale
    for i, (day, v) in enumerate(days):
        bx0 = gx0 + i * bw + bw * 0.2
        bx1 = gx0 + (i + 1) * bw - bw * 0.2
        top = gy1 - v * scale
        d.rounded_rectangle((bx0, top, bx1, gy1), radius=6, fill=INDIGO if v > 40 else (196, 189, 255))
        d.text(((bx0 + bx1) / 2, gy1 + 18), day, font=B_(15, 600), fill=MUTED, anchor="mm")
    xx = gx0
    while xx < gx1:
        d.line((xx, base_y, min(xx + 8, gx1), base_y), fill=INK_SOFT, width=2)
        xx += 14
    return save(im, "landing.jpg")


# ---------------------------------------------------------------- updates

def updates():
    BLUE = (37, 99, 235)
    im = Image.new("RGBA", (W, H), (255, 255, 255, 255))
    d = ImageDraw.Draw(im)
    x = 64
    brand(im, d, x, 52)
    d.text((x, 150), "BUILD LOG", font=B_(21, 750), fill=BLUE)
    f = H_(62, 850)
    d.text((x, 190), "What we shipped,", font=f, fill=(10, 10, 10))
    d.text((x, 190 + 68), "every day.", font=f, fill=(10, 10, 10))
    fb, lb, sb = fit(d, "Revluma builds in public: what we shipped, what Shopify merchants taught us, and what comes next.",
                     lambda s: B_(s, 500), 560, 120, 27, lh=1.36)
    draw_lines(d, (x, 360), lb, fb, sb, (70, 70, 70), lh=1.36)
    d.rectangle((0, H - 8, W, H), fill=BLUE)

    # A stack of log entries, as on the page.
    entries = [("Dec 1", "Building in public, starting today"), ("Nov 30", "Rev can read a public storefront"),
               ("Nov 29", "See every signed-in device"), ("Nov 28", "Talk to Rev")]  # real entries on /updates
    ex0, ex1, ey = 700, 1140, 96
    for i, (date, title) in enumerate(entries):
        box = (ex0, ey, ex1, ey + 98)
        if i == 0:
            shadow(im, box, 18, blur=16, offset=(0, 8), alpha=40)
        d.rounded_rectangle(box, radius=18, fill=(255, 255, 255), outline=(231, 231, 231), width=2)
        d.text((ex0 + 26, ey + 30), date, font=B_(17, 650), fill=BLUE if i == 0 else (107, 107, 107), anchor="lm")
        ft = H_(23, 780)
        t = title if d.textlength(title, font=ft) < ex1 - ex0 - 52 else title[:34] + "…"
        d.text((ex0 + 26, ey + 64), t, font=ft, fill=(10, 10, 10), anchor="lm")
        ey += 112
    return save(im, "updates.jpg")


if __name__ == "__main__":
    waitlist()
    landing()
    updates()

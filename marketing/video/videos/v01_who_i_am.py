"""
Video 1, "Who I am" (about 47 s). The script is in marketing/video/PLAN.md.

Optional visuals from Splendor go in marketing/video/assets/v01/:
  hook.jpg  shown behind the opening line (dimmed)
  face.jpg  shown behind the outro
Without them the motion-graphic versions are used.
"""
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from render import (  # noqa: E402
    BLUE, GREY, INK, LIGHT, OFF, WHITE, W, H, SAFE_LEFT, SAFE_RIGHT, SAFE_TOP,
    Beat, back_out, body, clamp, cover, draw_text_block, ease_in_out, ease_out, head, mix,
    paste_icon, rounded, text_w,
)
from PIL import Image, ImageDraw  # noqa: E402

ID = "v01"
CW = SAFE_RIGHT - SAFE_LEFT  # content width
_cover_cache = {}


def _photo(ctx, name, dim=0.55):
    p = ctx.assets / name
    if not p.exists():
        return False
    if name not in _cover_cache:
        _cover_cache[name] = cover(p)
    im = _cover_cache[name].copy()
    # slow push-in
    s = 1.0 + 0.06 * ctx.p
    big = im.resize((int(W * s), int(H * s)), Image.LANCZOS)
    l, t = (big.width - W) // 2, (big.height - H) // 2
    ctx.img.alpha_composite(big.crop((l, t, l + W, t + H)))
    ctx.img.alpha_composite(Image.new("RGBA", (W, H), INK + (int(255 * dim),)))
    return True


def _kicker(ctx, text, y, dark=True, delay=0.0):
    a = ease_out((ctx.t - delay) / 0.3)
    draw_text_block(ctx.img, text.upper(), body(34, 700), SAFE_LEFT, y + 20 * (1 - a), CW,
                    BLUE, alpha=a)


# ---------------------------------------------------------------- 1 hook
def hook(ctx):
    has_photo = _photo(ctx, "hook.jpg", 0.6)
    if not has_photo:
        # faint grid
        d = ImageDraw.Draw(ctx.img)
        for x in range(0, W, 90):
            d.line([(x, 0), (x, H)], fill=(28, 28, 28))
        for y in range(0, H, 90):
            d.line([(0, y), (W, y)], fill=(28, 28, 28))
    _kicker(ctx, "Building from Nigeria", SAFE_TOP + 60)
    s = back_out(ctx.t / 0.45, 1.4)
    size = max(10, int(470 * s))
    f = head(size, 900)
    d = ImageDraw.Draw(ctx.img)
    tw = text_w(d, "$0", f)
    x = (W - tw) / 2
    y = 520 - size * 0.12
    d.text((x, y), "$", font=f, fill=WHITE)
    d.text((x + text_w(d, "$", f), y), "0", font=f, fill=BLUE)
    a = ease_out((ctx.t - 0.6) / 0.4)
    draw_text_block(ctx.img, "server budget", head(84, 800), SAFE_LEFT, 1010 + 30 * (1 - a), CW, WHITE, align="center", alpha=a)


# ---------------------------------------------------------------- 2 name card
def name_card(ctx):
    ctx.img.paste(OFF + (255,), (0, 0, W, H))
    a = ease_out(ctx.t / 0.4)
    paste_icon(ctx.img, SAFE_LEFT, SAFE_TOP + 40 - 30 * (1 - a), 120, a)
    draw_text_block(ctx.img, "Splendor Benjamin", head(104, 900), SAFE_LEFT, SAFE_TOP + 210 + 40 * (1 - a), CW, INK, alpha=a)
    b = ease_out((ctx.t - 0.35) / 0.4)
    draw_text_block(ctx.img, "Founder and developer, Revluma", body(46, 600), SAFE_LEFT, SAFE_TOP + 450, CW, GREY, alpha=b)
    c = ease_out((ctx.t - 2.6) / 0.5)
    y = SAFE_TOP + 600
    rounded(ctx.img, (SAFE_LEFT, y, SAFE_RIGHT, y + 330), 36, WHITE, outline=LIGHT, alpha=c, shadow=True)
    draw_text_block(ctx.img, "Finds where Shopify stores lose sales they had already earned.",
                    head(62, 800), SAFE_LEFT + 50, y + 55, CW - 100, INK, alpha=c,
                    highlight={"already", "earned"})


# ---------------------------------------------------------------- 3 leaks
LEAKS = [
    ("Price jumps at checkout", "$34 on the product. $49 at the last step."),
    ("Sale banner still up", "\"Cyber Monday, today only\" on Tuesday."),
    ("Button goes to the wrong page", "\"Create your unique piece\" opens phone dust plugs."),
]


def leaks(ctx):
    ctx.img.paste(INK + (255,), (0, 0, W, H))
    count = int(200 * ease_out(ctx.t / 1.6))
    d = ImageDraw.Draw(ctx.img)
    f = head(150, 900)
    label = f"{count}+"
    d.text((SAFE_LEFT, SAFE_TOP + 10), label, font=f, fill=BLUE)
    draw_text_block(ctx.img, "Shopify stores checked by hand", body(42, 600), SAFE_LEFT, SAFE_TOP + 190, CW, WHITE)
    # each card enters when the voice names it (fractions of the beat)
    starts = [0.30, 0.52, 0.74]
    y = SAFE_TOP + 300
    for (title, sub), st in zip(LEAKS, starts):
        a = ease_out((ctx.p - st) / 0.06)
        if a <= 0:
            y += 218
            continue
        x_off = 60 * (1 - a)
        rounded(ctx.img, (SAFE_LEFT + x_off, y, SAFE_RIGHT + x_off, y + 200), 30, (24, 24, 24), outline=(55, 55, 55), alpha=a)
        rounded(ctx.img, (SAFE_LEFT + x_off, y, SAFE_LEFT + 14 + x_off, y + 200), 7, BLUE, alpha=a)
        draw_text_block(ctx.img, title, head(50, 800), SAFE_LEFT + 50 + x_off, y + 30, CW - 90, WHITE, alpha=a)
        draw_text_block(ctx.img, sub, body(34, 500), SAFE_LEFT + 50 + x_off, y + 98, CW - 90, (190, 190, 190), alpha=a)
        y += 218


# ---------------------------------------------------------------- 4 analytics blind spot
def blind_spot(ctx):
    ctx.img.paste(OFF + (255,), (0, 0, W, H))
    draw_text_block(ctx.img, "What the owner sees", body(36, 700), SAFE_LEFT, SAFE_TOP + 40, CW, GREY)
    draw_text_block(ctx.img, "Sales", head(80, 900), SAFE_LEFT, SAFE_TOP + 90, CW, INK)
    box = (SAFE_LEFT, SAFE_TOP + 230, SAFE_RIGHT, SAFE_TOP + 820)
    rounded(ctx.img, box, 36, WHITE, outline=LIGHT, shadow=True)
    pts = [0.62, 0.66, 0.6, 0.68, 0.64, 0.7, 0.66, 0.58, 0.5, 0.44, 0.47, 0.38, 0.33]
    reveal = ease_in_out(ctx.p / 0.55)
    x0, x1 = box[0] + 60, box[2] - 60
    y0, y1 = box[1] + 70, box[3] - 70
    xy = [(x0 + (x1 - x0) * i / (len(pts) - 1), y1 - (y1 - y0) * v) for i, v in enumerate(pts)]
    upto = reveal * (len(xy) - 1)
    d = ImageDraw.Draw(ctx.img)
    for gy in range(4):
        yy = y0 + (y1 - y0) * gy / 3
        d.line([(x0, yy), (x1, yy)], fill=LIGHT, width=2)
    line = [xy[0]]
    for i in range(1, len(xy)):
        if i <= upto:
            line.append(xy[i])
        else:
            f = upto - (i - 1)
            if f > 0:
                line.append(mix(xy[i - 1], xy[i], f))
            break
    if len(line) > 1:
        d.line(line, fill=INK, width=9, joint="curve")
        d.ellipse((line[-1][0] - 14, line[-1][1] - 14, line[-1][0] + 14, line[-1][1] + 14), fill=INK)
    q = back_out((ctx.p - 0.6) / 0.12, 1.8)
    if q > 0:
        fq = head(int(260 * q) + 1, 900)
        d.text((x1 - 170, y0 - 40), "?", font=fq, fill=BLUE)


# ---------------------------------------------------------------- 5 product
STEPS = [("Started", 100), ("Contact", 94), ("Address", 87), ("Shipping", 80), ("Payment", 47), ("Order", 41)]


def product(ctx):
    ctx.img.paste(OFF + (255,), (0, 0, W, H))
    a = ease_out(ctx.t / 0.4)
    paste_icon(ctx.img, SAFE_LEFT, SAFE_TOP + 20, 72, a)
    draw_text_block(ctx.img, "Revluma", head(52, 900), SAFE_LEFT + 92, SAFE_TOP + 28, CW, INK, alpha=a)
    draw_text_block(ctx.img, "Demo data", body(28, 600), SAFE_RIGHT - 160, SAFE_TOP + 44, 160, GREY, alpha=a)
    # source chips
    chips = ["Checkouts", "Orders", "Refunds", "Stock", "Checkout steps"]
    x, y = SAFE_LEFT, SAFE_TOP + 130
    for i, c in enumerate(chips):
        ca = ease_out((ctx.p - 0.04 - i * 0.045) / 0.05)
        fnt = body(34, 700)
        d = ImageDraw.Draw(ctx.img)
        w = text_w(d, c, fnt) + 56
        if x + w > SAFE_RIGHT:
            x, y = SAFE_LEFT, y + 82
        last = i == len(chips) - 1
        rounded(ctx.img, (x, y, x + w, y + 66), 33, BLUE if last else WHITE, outline=None if last else LIGHT, alpha=ca)
        draw_text_block(ctx.img, c, fnt, x + 28, y + 13, w, WHITE if last else INK, alpha=ca)
        x += w + 16
    # funnel card
    top = SAFE_TOP + 300
    fa = ease_out((ctx.p - 0.3) / 0.08)
    rounded(ctx.img, (SAFE_LEFT, top, SAFE_RIGHT, top + 640), 36, WHITE, outline=LIGHT, alpha=fa, shadow=True)
    draw_text_block(ctx.img, "Checkout steps, last 28 days", body(34, 700), SAFE_LEFT + 44, top + 36, CW, GREY, alpha=fa)
    bar_x0, bar_x1 = SAFE_LEFT + 250, SAFE_RIGHT - 120
    for i, (name, v) in enumerate(STEPS):
        ba = ease_out((ctx.p - 0.34 - i * 0.03) / 0.08)
        yy = top + 105 + i * 86
        hot = name == "Payment"
        draw_text_block(ctx.img, name, body(34, 700 if hot else 600), SAFE_LEFT + 44, yy + 10, 200, BLUE if hot else INK, alpha=fa)
        rounded(ctx.img, (bar_x0, yy + 8, bar_x1, yy + 58), 12, (240, 240, 240), alpha=fa)
        wv = (bar_x1 - bar_x0) * v / 100 * ba
        if wv > 24:
            rounded(ctx.img, (bar_x0, yy + 8, bar_x0 + wv, yy + 58), 12, BLUE if hot else INK, alpha=fa)
        draw_text_block(ctx.img, f"{int(v * ba)}%", body(32, 700), bar_x1 + 16, yy + 12, 110, BLUE if hot else INK, alpha=fa * ba)


# ---------------------------------------------------------------- 6 outro
def outro(ctx):
    has_photo = _photo(ctx, "face.jpg", 0.45)
    if not has_photo:
        ctx.img.paste(INK + (255,), (0, 0, W, H))
    a = ease_out(ctx.t / 0.4)
    _kicker(ctx, "Building in public", SAFE_TOP + 60)
    for i, line in enumerate(["The numbers.", "The wins.", "The mistakes."]):
        la = ease_out((ctx.t - 0.15 - i * 0.55) / 0.35)
        draw_text_block(ctx.img, line, head(104, 900), SAFE_LEFT, SAFE_TOP + 140 + i * 118 + 30 * (1 - la), CW,
                        BLUE if i == 2 else WHITE, alpha=la)
    b = ease_out((ctx.t - 2.6) / 0.4)
    y = SAFE_TOP + 640
    rounded(ctx.img, (SAFE_LEFT, y, SAFE_RIGHT, y + 130), 65, BLUE, alpha=b)
    draw_text_block(ctx.img, "Follow along", head(58, 800), SAFE_LEFT, y + 32, CW, WHITE, align="center", alpha=b)
    paste_icon(ctx.img, (W - 80) / 2, y + 170, 80, b)


BEATS = [
    Beat("I'm building a company from Nigeria with a server budget of zero dollars.", hook, bg="dark", highlight={"zero", "dollars"}),
    Beat("I'm Splendor. I build Revluma. It finds the places where Shopify stores lose sales they'd already earned.", name_card, bg="light", highlight={"revluma"}),
    Beat("I've checked more than two hundred Shopify stores by hand. A price that jumps at checkout. A sale banner still up after the sale ended. A button that goes to the wrong page.", leaks, bg="dark", highlight={"hundred"}),
    Beat("None of that shows up in normal analytics. The store owner just sees fewer sales, and never finds out why.", blind_spot, bg="light", highlight={"why"}),
    Beat("So Revluma reads the store itself. Checkouts, orders, refunds, stock, and now every checkout step. And it points at the leak, and the evidence behind it.", product, bg="light", highlight={"leak", "evidence"}),
    Beat("I'm building it in public. The numbers, the wins, the mistakes. Follow along.", outro, bg="dark", highlight={"public"}),
]

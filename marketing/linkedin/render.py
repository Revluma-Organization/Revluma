"""
Render LinkedIn posts for the Revluma page and Splendor's profile, and check
every post against the LinkedIn rules in marketing/linkedin/PLAYBOOK.md.

    python3 marketing/linkedin/render.py marketing/linkedin/days/day02.py

Each day file defines TITLE, INTRO and POSTS (see days/day02.py). A post's
media is either an "image" (one 1080x1350 card, the portrait size that fills
the mobile feed) or a "carousel" (a PDF of 1080x1350 slides, uploaded on
LinkedIn as a document). Output goes to marketing/linkedin/out/<day>/
(git-ignored) with a posting sheet next to it.

Uses the house look and fonts from marketing/x/render.py.
"""
from __future__ import annotations

import importlib.util
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]

_spec = importlib.util.spec_from_file_location("xrender", ROOT / "marketing/x/render.py")
X = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(X)

W, H = 1080, 1350
PAD = 88
BLUE, BLUE_ON_DARK, INK, SOFT, MUTED, LINE, WHITE = (
    X.BLUE, X.BLUE_ON_DARK, X.INK, X.SOFT, X.MUTED, X.LINE, X.WHITE)
H_, B_, fit, draw_lines = X.H_, X.B_, X.fit, X.draw_lines

ACCOUNTS = {
    "brand": {"name": "Revluma", "sub": "For Shopify merchants"},
    "founder": {"name": "Splendor Benjamin", "sub": "Founder, Revluma"},
}


# ---------------------------------------------------------------- frame

def canvas(dark=False):
    im = Image.new("RGB", (W, H), INK if dark else WHITE)
    return im, ImageDraw.Draw(im)


def footer(im, d, account, dark=False, page=None):
    acc = ACCOUNTS[account]
    y = H - PAD - 54
    icon = Image.open(X.ICON).convert("RGBA").resize((58, 58), Image.LANCZOS)
    if dark:
        chip = Image.new("RGBA", (58, 58), (255, 255, 255, 255))
        mask = Image.new("L", (58, 58), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, 57, 57), radius=14, fill=255)
        chip.alpha_composite(icon)
        im.paste(chip, (PAD, y - 2), mask)
    else:
        im.paste(icon, (PAD - 6, y - 2), icon)
    tx = PAD + 72
    d.text((tx, y), acc["name"], font=H_(29, 800), fill=WHITE if dark else INK)
    d.text((tx, y + 35), acc["sub"], font=B_(23, 500), fill=(170, 170, 170) if dark else MUTED)
    if page:
        label = page
        f = B_(24, 600)
        d.text((W - PAD - d.textlength(label, font=f), y + 18), label, font=f,
               fill=(170, 170, 170) if dark else MUTED)


def eyebrow(d, text, dark=False, y=PAD):
    d.text((PAD, y), text.upper(), font=B_(25, 700), fill=BLUE_ON_DARK if dark else BLUE)
    return y + 56


# ---------------------------------------------------------------- cards and slides

def slide_cover(s, account, page=None):
    """Big title, sub line and a swipe cue. s: eyebrow, title, highlight, sub, cue, dark"""
    dark = s.get("dark", False)
    im, d = canvas(dark)
    top = eyebrow(d, s.get("eyebrow", ""), dark) if s.get("eyebrow") else PAD
    bottom = H - PAD - 130
    f, lines, size = fit(d, s["title"], lambda z: H_(z, 850), W - 2 * PAD, 620, 120, lh=1.04)
    t_h = int(len(lines) * size * 1.04)
    sub = s.get("sub")
    s_h = 0
    if sub:
        fs, sl, ss = fit(d, sub, lambda z: B_(z, 500), W - 2 * PAD, 240, 44, lh=1.32)
        s_h = 40 + int(len(sl) * ss * 1.32)
    y = top + max(0, (bottom - top - t_h - s_h) // 2)
    y = draw_lines(d, (PAD, y), lines, f, size, WHITE if dark else INK, lh=1.04,
                   highlight=s.get("highlight"), hl_fill=BLUE_ON_DARK if dark else BLUE)
    if sub:
        draw_lines(d, (PAD, y + 40), sl, fs, ss, (200, 200, 200) if dark else SOFT, lh=1.32)
    if s.get("cue"):
        f2 = H_(30, 800)
        label = s["cue"]
        tw = int(d.textlength(label, font=f2))
        bx, by = W - PAD - tw - 64, H - PAD - 210
        d.rounded_rectangle((bx, by, bx + tw + 64, by + 70), radius=35, fill=BLUE)
        d.text((bx + 32, by + 17), label, font=f2, fill=WHITE)
    footer(im, d, account, dark, page)
    return im


def slide_point(s, account, page=None):
    """One numbered step and its fix, centred on the slide. s: num, title, body, fix"""
    im, d = canvas(False)
    top, bottom = PAD, H - PAD - 120
    inner = W - 2 * PAD - 80
    f, lines, size = fit(d, s["title"], lambda z: H_(z, 850), W - 2 * PAD, 340, 96, lh=1.06)
    fb = lb = None
    if s.get("body"):
        fb, lb, sb = fit(d, s["body"], lambda z: B_(z, 500), W - 2 * PAD, 300, 46, 28, lh=1.36)
    if s.get("fix"):
        ff, lf, sf = fit(d, s["fix"], lambda z: B_(z, 650), inner, 300, 44, 26, lh=1.34)
    num_h = 190
    t_h = int(len(lines) * size * 1.06)
    b_h = (36 + int(len(lb) * sb * 1.36)) if lb else 0
    box_h = (100 + int(len(lf) * sf * 1.34) + 44) if s.get("fix") else 0
    total = num_h + t_h + b_h + (56 + box_h if box_h else 0)
    y = top + max(0, (bottom - top - total) // 2)
    d.text((PAD - 4, y - 20), s["num"], font=H_(170, 900), fill=BLUE)
    y += num_h
    y = draw_lines(d, (PAD, y), lines, f, size, INK, lh=1.06)
    if lb:
        y = draw_lines(d, (PAD, y + 36), lb, fb, sb, SOFT, lh=1.36)
    if box_h:
        y += 56
        d.rounded_rectangle((PAD, y, W - PAD, y + box_h), radius=30, fill=(243, 246, 255))
        d.text((PAD + 40, y + 38), "THE FIX", font=B_(26, 800), fill=BLUE)
        draw_lines(d, (PAD + 40, y + 92), lf, ff, sf, INK, lh=1.34)
    footer(im, d, account, False, page)
    return im


def slide_list(s, account, page=None):
    """Title + numbered steps. s: eyebrow, title, items, dark"""
    dark = s.get("dark", False)
    im, d = canvas(dark)
    y = eyebrow(d, s.get("eyebrow", ""), dark) if s.get("eyebrow") else PAD
    f, lines, size = fit(d, s["title"], lambda z: H_(z, 850), W - 2 * PAD, 300, 84, lh=1.05)
    y = draw_lines(d, (PAD, y), lines, f, size, WHITE if dark else INK, lh=1.05) + 36
    items = s["items"]
    avail = H - y - PAD - 170 - (90 if s.get("sub") else 0)
    per = avail // len(items)
    for i, item in enumerate(items, 1):
        d.line((PAD, y, W - PAD, y), fill=(45, 45, 45) if dark else LINE, width=2)
        d.text((PAD, y + 24), f"{i:02d}", font=H_(40, 800), fill=BLUE_ON_DARK if dark else BLUE)
        fi, li, si = fit(d, item, lambda z: B_(z, 600), W - 2 * PAD - 90, per - 40, 46, 22, lh=1.28)
        draw_lines(d, (PAD + 90, y + 20), li, fi, si, WHITE if dark else INK, lh=1.28)
        y += per
    if s.get("sub"):
        fs, sl, ss = fit(d, s["sub"], lambda z: B_(z, 600), W - 2 * PAD, 80, 32, 22, lh=1.3)
        draw_lines(d, (PAD, y + 10), sl, fs, ss, BLUE_ON_DARK if dark else BLUE, lh=1.3)
    footer(im, d, account, dark, page)
    return im


def slide_stats(s, account, page=None):
    """Title + 2x2 grid of numbers. s: eyebrow, title, stats [(num, label)], sub, dark"""
    dark = s.get("dark", False)
    im, d = canvas(dark)
    y = eyebrow(d, s.get("eyebrow", ""), dark) if s.get("eyebrow") else PAD
    f, lines, size = fit(d, s["title"], lambda z: H_(z, 850), W - 2 * PAD, 300, 92, lh=1.05)
    y = draw_lines(d, (PAD, y), lines, f, size, WHITE if dark else INK, lh=1.05) + 44
    stats = s["stats"]
    cols = 2
    cw = (W - 2 * PAD - 28) // cols
    rows = (len(stats) + 1) // cols
    sub_h = 120 if s.get("sub") else 0
    ch = (H - y - PAD - 170 - sub_h) // rows
    for i, (num, label) in enumerate(stats):
        cx = PAD + (i % cols) * (cw + 28)
        cy = y + (i // cols) * ch
        d.rounded_rectangle((cx, cy, cx + cw, cy + ch - 26), radius=28,
                            outline=(50, 50, 50) if dark else LINE, width=2)
        fnum, _, snum = fit(d, num, lambda z: H_(z, 850), cw - 60, 130, 120, 40)
        d.text((cx + 30, cy + 26), num, font=fnum, fill=BLUE_ON_DARK if dark else BLUE)
        fl, ll, sl = fit(d, label, lambda z: B_(z, 600), cw - 60, ch - 26 - snum - 70, 38, 20, lh=1.25)
        draw_lines(d, (cx + 30, cy + 44 + snum), ll, fl, sl, WHITE if dark else INK, lh=1.25)
    if s.get("sub"):
        fs, sl2, ss = fit(d, s["sub"], lambda z: B_(z, 500), W - 2 * PAD, sub_h - 20, 34, 22, lh=1.3)
        draw_lines(d, (PAD, y + rows * ch + 4), sl2, fs, ss, (200, 200, 200) if dark else SOFT, lh=1.3)
    footer(im, d, account, dark, page)
    return im


def slide_leak(s, account, page=None):
    """A real leak found on a live store (see X.leak_block). s: eyebrow, title,
    a_label, a_value, b_label, b_value, cost, fix, dark"""
    dark = s.get("dark", False)
    im, d = canvas(dark)
    top = eyebrow(d, s.get("eyebrow", ""), dark) if s.get("eyebrow") else PAD
    X.leak_block(d, s, PAD, top + 40, W - 2 * PAD, H - PAD - 150, dark, bh=400, title_size=92, text_size=44)
    footer(im, d, account, dark, page)
    return im


SLIDES = {"leak": slide_leak, "cover": slide_cover, "point": slide_point, "list": slide_list, "stats": slide_stats}


def render_media(media, account, out: Path, stem: str) -> list[Path]:
    if media["type"] == "image":
        c = dict(media["card"])
        im = SLIDES[c.pop("kind")](c, account)
        path = out / f"{stem}.png"
        im.save(path, "PNG", optimize=True)
        return [path]
    if media["type"] == "carousel":
        slides = media["slides"]
        ims = []
        for i, s in enumerate(slides, 1):
            s = dict(s)
            ims.append(SLIDES[s.pop("kind")](s, account, page=f"{i} / {len(slides)}"))
        pdf = out / f"{stem}.pdf"
        ims[0].save(pdf, "PDF", save_all=True, append_images=ims[1:], resolution=150)
        cover = out / f"{stem}-cover.png"  # for review only; post the PDF
        ims[0].save(cover, "PNG", optimize=True)
        return [pdf, cover]
    raise ValueError(media["type"])


# ---------------------------------------------------------------- checks

LINK_RE = re.compile(r"(https?://|www\.|\b[a-z0-9-]+\.(?:com|co|io|ai|app|net|org|store|shop)\b)", re.I)
HASHTAG_RE = re.compile(r"(?<!\w)#\w+")


def see_more(text: str) -> str:
    """What shows before "...more" in the app: about 140 characters and at most
    3 lines, where a blank line uses up a line (see PLAYBOOK.md)."""
    shown, used = [], 0
    for line in text.split("\n")[:3]:
        if used >= 140:
            break
        shown.append(line[: 140 - used])
        used += max(len(line), 1)
    return "\n".join(shown)


def check(p) -> list[str]:
    text = p["text"]
    problems = []
    first_break = text.find("\n\n")
    hook = text if first_break < 0 else text[:first_break]
    if len(hook) > 140:
        problems.append(f"hook is {len(hook)} chars; keep it under 140 so it shows on mobile")
    if LINK_RE.search(text):
        problems.append(f"link or domain in the post body ({LINK_RE.search(text).group(0)}); put it in the first comment")
    if "\u2014" in text or "\u2013" in text or ("\u2014" in p.get("first_comment", "")):
        problems.append("em or en dash")
    n = len(text)
    lo, hi = p.get("length", (900, 2600))
    if not lo <= n <= hi:
        problems.append(f"{n} chars; aim for {lo} to {hi}")
    tags = HASHTAG_RE.findall(text)
    if len(tags) > 3:
        problems.append(f"{len(tags)} hashtags; use 3 at most")
    body = HASHTAG_RE.sub("", text).strip()
    last = [ln for ln in body.split("\n") if ln.strip()][-1]
    if "?" not in last and not p.get("no_question"):
        problems.append("does not end on a question")
    if not p.get("media"):
        problems.append("no image or carousel")
    return problems


# ---------------------------------------------------------------- day runner

def run(day_file: str):
    spec = importlib.util.spec_from_file_location("day", day_file)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    day = Path(day_file).stem
    out = HERE / "out" / day
    out.mkdir(parents=True, exist_ok=True)
    all_problems = []
    md = [f"# {mod.TITLE}\n\n", mod.INTRO.strip() + "\n"]
    labels = {"founder": "Splendor (personal profile)", "brand": "Revluma (company page)"}
    for acc in ("founder", "brand"):
        posts = [p for p in mod.POSTS if p["account"] == acc]
        if not posts:
            continue
        md.append(f"\n## {labels[acc]}\n")
        for i, p in enumerate(posts, 1):
            files = render_media(p["media"], acc, out, f"{acc}-{i:02d}-{p['slug']}") if p.get("media") else []
            problems = check(p)
            all_problems += [f"{labels[acc]} #{i}: {x}" for x in problems]
            md.append(f"\n### {p['time']} WAT · {p['kind']}\n\n")
            if files:
                kind = "Upload as a document (PDF)" if files[0].suffix == ".pdf" else "Attach image"
                md.append(f"{kind}: `{files[0].name}`")
                if p["media"].get("doc_title"):
                    md.append(f" · document title: **{p['media']['doc_title']}**")
                md.append("\n\n")
            md.append(f"**Post** ({len(p['text'])} characters). Shows before \"...more\" on mobile:\n\n")
            md.append("> " + see_more(p["text"]).replace("\n", "\n> ") + "\n\n")
            md.append(f"```\n{p['text']}\n```\n\n")
            if p.get("first_comment"):
                md.append(f"**First comment** (post it yourself within a minute of publishing):\n\n```\n{p['first_comment']}\n```\n\n")
            for extra in p.get("extras", []):
                md.append(f"**{extra['label']}**\n\n```\n{extra['text']}\n```\n\n")
            if p.get("note"):
                md.append(f"_{p['note']}_\n")
    for section in getattr(mod, "APPENDIX", []):
        md.append(f"\n## {section['title']}\n\n{section['body'].strip()}\n")
    (out / "posting-sheet.md").write_text("".join(md))
    if all_problems:
        print("CHECKS FAILED:\n  " + "\n  ".join(all_problems))
        sys.exit(1)
    print(f"ok: {len(mod.POSTS)} posts -> {out}")


if __name__ == "__main__":
    run(sys.argv[1])

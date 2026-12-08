"""
Render vertical short-form videos (1080x1920, 30 fps) for TikTok, Reels,
YouTube Shorts, X and LinkedIn.

    python3 marketing/video/render.py marketing/video/videos/v01_who_i_am.py

A video file defines BEATS: one voiceover clip each (assets/<id>/vo_NN.wav)
plus a scene function `draw(ctx)` that paints one frame. The renderer trims the
silence around each clip, lays the beats end to end, times word-by-word
captions inside each beat, and pipes frames to ffmpeg.

House look: black or white cards, black ink, one blue (#2563eb), Schibsted
Grotesk headlines, Instrument Sans body, the Revluma bird.

Needs: pip install pillow imageio-ffmpeg fonttools brotli
Fonts: @fontsource-variable/schibsted-grotesk and instrument-sans (npm pack),
converted to TTF on first run into out/_fonts.
"""
from __future__ import annotations

import array
import importlib.util
import math
import os
import re
import subprocess
import sys
import tempfile
import wave
from dataclasses import dataclass, field
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
FONT_DIR = OUT / "_fonts"
ICON = ROOT / "Frontend/assets/images/Revluma-icon.png"

W, H, FPS = 1080, 1920, 30
BLUE = (37, 99, 235)
INK = (10, 10, 10)
WHITE = (255, 255, 255)
GREY = (115, 115, 115)
LIGHT = (229, 231, 235)
OFF = (247, 247, 245)

# Platform safe zone: keep text out of the top 250 px, bottom 420 px and the
# right 120 px (TikTok / Reels buttons).
SAFE_TOP, SAFE_BOTTOM, SAFE_RIGHT, SAFE_LEFT = 250, H - 420, W - 120, 90
CAPTION_Y = 1330


# ---------------------------------------------------------------- fonts
def _font_sources() -> list[Path]:
    return [Path("/tmp/fonts"), ROOT / "Frontend/Landing/node_modules/@fontsource-variable"]


def _ensure_fonts() -> dict[str, Path]:
    FONT_DIR.mkdir(parents=True, exist_ok=True)
    wanted = {
        "head": ("schibsted-grotesk", "schibsted-grotesk-latin-wght-normal.woff2", "schibsted.ttf"),
        "body": ("instrument-sans", "instrument-sans-latin-wght-normal.woff2", "instrument.ttf"),
    }
    out = {}
    for key, (pkg, woff, ttf) in wanted.items():
        dst = FONT_DIR / ttf
        if not dst.exists():
            from fontTools.ttLib import TTFont

            src = None
            for base in _font_sources():
                for cand in (base / pkg / "files" / woff, base / f"fontsource-variable-{pkg}" / "files" / woff):
                    for c in [cand, *base.glob(f"*{pkg}*/files/{woff}")]:
                        if c.exists():
                            src = c
                            break
            if not src:
                sys.exit(f"Font {woff} not found. Run: cd /tmp/fonts && npm pack @fontsource-variable/{pkg} && tar xzf *.tgz")
            t = TTFont(src)
            t.flavor = None
            t.save(dst)
        out[key] = dst
    return out


FONTS = _ensure_fonts()
_font_cache: dict = {}


def font(kind: str, size: int, weight: int = 400) -> ImageFont.FreeTypeFont:
    key = (kind, size, weight)
    if key not in _font_cache:
        f = ImageFont.truetype(str(FONTS[kind]), size)
        try:
            f.set_variation_by_axes([weight])
        except Exception:
            pass
        _font_cache[key] = f
    return _font_cache[key]


def head(size: int, weight: int = 800):
    return font("head", size, weight)


def body(size: int, weight: int = 500):
    return font("body", size, weight)


# ---------------------------------------------------------------- easing
def clamp(x, a=0.0, b=1.0):
    return max(a, min(b, x))


def ease_out(t):
    t = clamp(t)
    return 1 - (1 - t) ** 3


def ease_in_out(t):
    t = clamp(t)
    return 4 * t ** 3 if t < 0.5 else 1 - (-2 * t + 2) ** 3 / 2


def back_out(t, s=1.6):
    t = clamp(t)
    return 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2


def mix(a, b, t):
    return tuple(int(round(x + (y - x) * t)) for x, y in zip(a, b))


# ---------------------------------------------------------------- drawing helpers
def text_w(draw, s, fnt):
    return draw.textlength(s, font=fnt)


def wrap(draw, s, fnt, max_w):
    words, lines, cur = s.split(), [], ""
    for w in words:
        trial = f"{cur} {w}".strip()
        if text_w(draw, trial, fnt) <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def draw_text_block(img, s, fnt, x, y, max_w, fill, align="left", line_gap=1.12, alpha=1.0, highlight=None, hl_fill=BLUE):
    """Wrapped text. `highlight`: set of words drawn in `hl_fill`. Returns bottom y."""
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    lh = int(fnt.size * line_gap)
    highlight = highlight or set()
    for line in wrap(d, s, fnt, max_w):
        lw = text_w(d, line, fnt)
        cx = x if align == "left" else (x + (max_w - lw) / 2 if align == "center" else x + max_w - lw)
        space = text_w(d, " ", fnt)
        for word in line.split(" "):
            bare = re.sub(r"[^\w$%.,'-]", "", word).strip(".,")
            d.text((cx, y), word, font=fnt, fill=(hl_fill if bare in highlight else fill) + (int(255 * alpha),))
            cx += text_w(d, word, fnt) + space
        y += lh
    img.alpha_composite(layer)
    return y


def rounded(img, box, r, fill, outline=None, width=2, alpha=1.0, shadow=False):
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    if shadow:
        sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
        ImageDraw.Draw(sh).rounded_rectangle((box[0], box[1] + 18, box[2], box[3] + 18), r, fill=(0, 0, 0, int(60 * alpha)))
        img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(24)))
    d.rounded_rectangle(box, r, fill=fill + (int(255 * alpha),), outline=(outline + (int(255 * alpha),)) if outline else None, width=width)
    img.alpha_composite(layer)


_icon_cache: dict = {}


def paste_icon(img, x, y, size, alpha=1.0):
    if size not in _icon_cache:
        _icon_cache[size] = Image.open(ICON).convert("RGBA").resize((size, size), Image.LANCZOS)
    ic = _icon_cache[size]
    if alpha < 1:
        ic = ic.copy()
        ic.putalpha(ic.getchannel("A").point(lambda v: int(v * alpha)))
    img.alpha_composite(ic, (int(x), int(y)))


def cover(path: Path, w=W, h=H):
    im = Image.open(path).convert("RGB")
    s = max(w / im.width, h / im.height)
    im = im.resize((int(im.width * s) + 1, int(im.height * s) + 1), Image.LANCZOS)
    l, t = (im.width - w) // 2, (im.height - h) // 2
    return im.crop((l, t, l + w, t + h)).convert("RGBA")


# ---------------------------------------------------------------- audio
@dataclass
class Beat:
    text: str
    draw: object  # callable(ctx)
    vo: str = ""
    bg: str = "dark"  # caption style: "dark" bg -> white captions, "light" -> ink captions
    highlight: set = field(default_factory=set)
    start: float = 0.0
    dur: float = 0.0


def trimmed_clip(path: Path, lead=0.08, tail=0.16, threshold=600):
    w = wave.open(str(path))
    sr, ch = w.getframerate(), w.getnchannels()
    a = array.array("h", w.readframes(w.getnframes()))
    if ch != 1:
        a = a[::ch]
    i = next((k for k, v in enumerate(a) if abs(v) > threshold), 0)
    j = len(a) - next((k for k, v in enumerate(reversed(a)) if abs(v) > threshold), 0)
    i = max(0, i - int(lead * sr))
    j = min(len(a), j + int(tail * sr))
    return a[i:j], sr


def build_audio(beats, vo_dir: Path, gap=0.12, pad_end=0.6):
    pcm, sr, t = array.array("h"), None, 0.0
    for n, beat in enumerate(beats, 1):
        clip, rate = trimmed_clip(vo_dir / (beat.vo or f"vo_{n:02d}.wav"))
        sr = sr or rate
        assert rate == sr, "all clips must share a sample rate"
        beat.start = t
        beat.dur = len(clip) / sr + gap
        pcm.extend(clip)
        pcm.extend(array.array("h", [0] * int(gap * sr)))
        t += beat.dur
    pcm.extend(array.array("h", [0] * int(pad_end * sr)))
    out = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return out, t + pad_end


# ---------------------------------------------------------------- captions
def caption_chunks(beat: Beat, max_words=3):
    """Split a beat's text into short chunks timed by character weight (+ pauses at punctuation)."""
    words = beat.text.split()
    chunks, cur = [], []
    for w in words:
        cur.append(w)
        if len(cur) >= max_words or re.search(r"[.,?!:]$", w):
            chunks.append(cur)
            cur = []
    if cur:
        chunks.append(cur)
    weights = []
    for c in chunks:
        s = " ".join(c)
        wgt = len(s) + 2
        if re.search(r"[.?!]$", s):
            wgt += 9
        elif re.search(r"[,:]$", s):
            wgt += 4
        weights.append(wgt)
    speak = max(0.1, beat.dur - 0.25)
    total = sum(weights)
    t, out = beat.start + 0.06, []
    for c, wgt in zip(chunks, weights):
        d = speak * wgt / total
        out.append((t, t + d, c))
        t += d
    return out


def draw_caption(img, chunk_words, t_in, t, style, highlight):
    s = " ".join(chunk_words)
    pop = back_out((t - t_in) / 0.14, 2.0)
    size = int(78 * (0.9 + 0.1 * pop))
    fnt = head(size, 800)
    d = ImageDraw.Draw(img)
    max_w = SAFE_RIGHT - SAFE_LEFT
    lines = wrap(d, s, fnt, max_w)
    lh = int(size * 1.1)
    y = CAPTION_Y - (len(lines) * lh) // 2
    fill = WHITE if style == "dark" else INK
    stroke = INK if style == "dark" else WHITE
    for line in lines:
        lw = text_w(d, line, fnt)
        x = SAFE_LEFT + (max_w - lw) / 2
        space = text_w(d, " ", fnt)
        for word in line.split(" "):
            bare = re.sub(r"[^\w$%'-]", "", word)
            col = BLUE if bare.lower() in highlight else fill
            d.text((x, y), word, font=fnt, fill=col, stroke_width=6, stroke_fill=stroke)
            x += text_w(d, word, fnt) + space
        y += lh


# ---------------------------------------------------------------- render
@dataclass
class Ctx:
    img: Image.Image
    t: float  # seconds since beat start
    p: float  # 0..1 progress through the beat
    dur: float
    T: float  # absolute time
    assets: Path


def load_video(path: Path):
    spec = importlib.util.spec_from_file_location("video", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def render(video_path: Path, preview_at: list[float] | None = None):
    mod = load_video(video_path)
    vid = mod.ID
    assets = HERE / "assets" / vid
    beats: list[Beat] = mod.BEATS
    audio, total = build_audio(beats, assets)
    caps = [(beat, c) for beat in beats for c in caption_chunks(beat)]
    out_dir = OUT / vid
    out_dir.mkdir(parents=True, exist_ok=True)

    def frame(T):
        idx = max(i for i, b in enumerate(beats) if b.start <= T or i == 0)
        beat = beats[idx]
        img = Image.new("RGBA", (W, H), INK + (255,))
        t = T - beat.start
        beat.draw(Ctx(img, t, clamp(t / beat.dur), beat.dur, T, assets))
        # fade between beats
        for b, (t0, t1, words) in caps:
            if t0 <= T < t1:
                draw_caption(img, words, t0, T, b.bg, {w.lower() for w in b.highlight})
        if T > total - 0.35:
            fade = Image.new("RGBA", (W, H), INK + (int(255 * clamp((T - (total - 0.35)) / 0.35)),))
            img.alpha_composite(fade)
        return img.convert("RGB")

    if preview_at:
        paths = []
        for T in preview_at:
            p = out_dir / f"preview_{T:05.2f}.jpg"
            frame(T).save(p, quality=85)
            paths.append(p)
        return paths

    ffmpeg = __import__("imageio_ffmpeg").get_ffmpeg_exe()
    mp4 = out_dir / f"{vid}.mp4"
    n = int(math.ceil(total * FPS))
    proc = subprocess.Popen([
        ffmpeg, "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-i", audio,
        "-c:v", "libx264", "-preset", "medium", "-crf", "19", "-pix_fmt", "yuv420p", "-profile:v", "high",
        "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-shortest", "-movflags", "+faststart", str(mp4),
    ], stdin=subprocess.PIPE)
    for i in range(n):
        proc.stdin.write(frame(i / FPS).tobytes())
        if i % 150 == 0:
            print(f"  frame {i}/{n}", flush=True)
    proc.stdin.close()
    proc.wait()
    os.unlink(audio)
    frame(min(2.0, total - 1)).save(out_dir / "cover.jpg", quality=90)
    print(f"wrote {mp4} ({total:.1f}s)")
    return mp4


if __name__ == "__main__":
    path = Path(sys.argv[1])
    if len(sys.argv) > 2 and sys.argv[2] == "--preview":
        times = [float(x) for x in sys.argv[3:]] or [1.0]
        for p in render(path, times):
            print(p)
    else:
        render(path)

"""
Cinematic full-frame renderer for story episodes made like a short anime documentary
(Part 2 onward): full-bleed 9:16 art, moving camera, anime transitions, animated
typography synced to voice words, small captions, generated sound effects.

The voice is timed per word from `assets/<ID>/words_asr.json` (made with an offline
speech recogniser, see STORY_SERIES.md). The episode file holds the corrected
script, so captions always show the right words; the recogniser only gives timing.

    python3 marketing/video/cine.py marketing/video/videos/s02_investigate.py --sheet
    python3 marketing/video/cine.py ... --preview 3.2 10.5      # 1080 x 1920 stills
    python3 marketing/video/cine.py ... --res 2160              # 4K master (+ 1080p copy)

Pictures are read from assets/<ID>/img4k/ (4x Real-ESRGAN, see upscale.py) and fall
back to assets/<ID>/img/. Product screenshots are read from assets/<ID>/screens/.
"""
from __future__ import annotations

import array
import difflib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import wave
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import render as R  # noqa: E402

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont  # noqa: E402

FPS = 30
SR = 48000
BW, BH = 1080, 1920          # layout space; everything is scaled by S = W / 1080
CYAN = (94, 234, 255)
AMBER = (255, 184, 77)
RED = (255, 77, 90)
WHITE = (255, 255, 255)


# ================================================================ episode model
@dataclass
class Shot:
    src: str                       # image name | "video:<path>" | "screen:<name>" | "black"
    at: str | None = None          # trigger word inside the scene text (None = scene start)
    dt: float = 0.0                # offset after the trigger (s)
    cam: tuple = ((0.5, 0.5, 1.0), (0.5, 0.5, 1.07))  # (cx, cy, zoom) start -> end, image fractions
    tr: str = "cut"                # cut | fade | flash | whip | glitch | black
    shake: float = 0.0             # impact shake on entry (layout px)
    panel: tuple | None = None     # for "present" shots: screenshot name + box (see draw)
    start: float = 0.0
    end: float = 0.0


@dataclass
class Fx:
    kind: str                      # title | tag | pulse | timeline | caption_off | sfx
    at: str | None = None
    dt: float = 0.0
    text: str = ""
    until: str | None = None       # trigger word that ends it (default: hold `dur`)
    dur: float = 1.8
    pos: tuple = (0.5, 0.36)       # screen fractions (title / tag) or image fractions (pulse)
    color: tuple = WHITE
    style: str = "slam"            # slam | glitch | type | soft
    size: int = 96
    items: tuple = ()              # timeline: ((label, trigger), ...)
    sound: str = ""                # sfx name to play at start
    start: float = 0.0
    end: float = 0.0


@dataclass
class Scene:
    vo: str                        # wav file in assets/<ID>/
    text: str                      # corrected script (exact words spoken)
    shots: list
    fx: list = field(default_factory=list)
    pre: float = 0.15              # silence before this clip
    start: float = 0.0             # when the voice starts
    dur: float = 0.0
    words: list = field(default_factory=list)   # [(t0, t1, word)]


# ================================================================ timing
def _norm(w: str) -> str:
    return re.sub(r"[^a-z0-9']", "", w.lower())


def align_words(text: str, asr: list, t0: float, clip_dur: float):
    """Transfer recogniser timings onto the corrected script words (difflib, interpolate the rest)."""
    words = text.split()
    a = [_norm(w) for w in words]
    b = [_norm(w) for w, _, _ in asr]
    st: list = [None] * len(words)
    en: list = [None] * len(words)
    sm = difflib.SequenceMatcher(a=a, b=b, autojunk=False)
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            for k in range(i2 - i1):
                st[i1 + k], en[i1 + k] = asr[j1 + k][1], asr[j1 + k][2]
        elif op == "replace" and j2 > j1:  # spread the recognised span over the script words
            s0, s1 = asr[j1][1], asr[j2 - 1][2]
            n = i2 - i1
            for k in range(n):
                st[i1 + k] = s0 + (s1 - s0) * k / n
                en[i1 + k] = s0 + (s1 - s0) * (k + 1) / n
    # interpolate gaps
    known = [i for i, v in enumerate(st) if v is not None]
    for i in range(len(words)):
        if st[i] is None:
            prev = max([k for k in known if k < i], default=None)
            nxt = min([k for k in known if k > i], default=None)
            ps = en[prev] if prev is not None else 0.0
            ns = st[nxt] if nxt is not None else clip_dur
            span = [k for k in range(len(words)) if (prev is None or k > prev) and (nxt is None or k < nxt)]
            j = span.index(i)
            st[i] = ps + (ns - ps) * j / len(span)
            en[i] = ps + (ns - ps) * (j + 1) / len(span)
    return [(t0 + s, t0 + e, w) for s, e, w in zip(st, en, words)]


def find_word(scene: Scene, key: str, after: float) -> float:
    key = key.lower()
    for t0, _, w in scene.words:
        if t0 + 1e-6 >= after and (_norm(w) == key or (len(key) >= 4 and _norm(w).startswith(key))):
            return t0
    raise SystemExit(f"trigger word {key!r} not found after {after:.2f}s in: {scene.text[:60]!r}")


def resolve(scenes: list[Scene], end_total: float):
    for n, sc in enumerate(scenes):
        nxt = scenes[n + 1] if n + 1 < len(scenes) else None
        scene_end = (nxt.start - nxt.pre) if nxt else end_total
        scene_begin = sc.start - sc.pre if n else 0.0
        cursor = sc.start
        for k, sh in enumerate(sc.shots):
            if k == 0 and not sh.at:
                sh.start = scene_begin + sh.dt
            else:
                sh.start = (find_word(sc, sh.at, cursor) if sh.at else sc.start) + sh.dt
                cursor = max(cursor, sh.start - sh.dt)
        for a, b in zip(sc.shots, sc.shots[1:] + [None]):
            a.end = b.start if b else scene_end
        for fx in sc.fx:
            fx.start = (find_word(sc, fx.at, sc.start) if fx.at else sc.start) + fx.dt
            if fx.items:
                fx.items = tuple((lab, find_word(sc, trig, sc.start) if isinstance(trig, str) else trig)
                                 for lab, trig in fx.items)
            if fx.until:
                fx.end = find_word(sc, fx.until, fx.start - 0.05)
            else:
                fx.end = fx.start + fx.dur


# ================================================================ audio
def _read_wav(p: Path):
    with wave.open(str(p)) as w:
        sr, n, ch = w.getframerate(), w.getnframes(), w.getnchannels()
        x = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768
    if ch == 2:
        x = x.reshape(-1, 2).mean(1)
    if sr != SR:
        t = np.arange(int(len(x) * SR / sr)) * sr / SR
        x = np.interp(t, np.arange(len(x)), x).astype(np.float32)
    return x


def _env(n, a=0.002, d=0.2):
    t = np.arange(n) / SR
    return np.minimum(1, t / max(a, 1e-4)) * np.exp(-t / d)


def _noise(n, seed):
    return np.random.default_rng(seed).standard_normal(n).astype(np.float32)


def _lp(x, k):  # crude one-pole low-pass, k in (0,1]
    y = np.empty_like(x)
    acc = 0.0
    for i in range(len(x)):  # short sounds only
        acc += k * (x[i] - acc)
        y[i] = acc
    return y


def sfx(name: str, seed: int = 0) -> np.ndarray:
    """Original sound effects synthesised from scratch (no samples, no licences)."""
    rng = np.random.default_rng(seed)
    if name == "ping":  # notification
        out = np.zeros(int(0.9 * SR), np.float32)
        for k, (f, d) in enumerate([(1318.5, 0.0), (1975.5, 0.11)]):
            i = int(d * SR)
            n = len(out) - i
            t = np.arange(n) / SR
            out[i:] += 0.5 * np.sin(2 * np.pi * f * t) * _env(n, 0.003, 0.22) + 0.12 * np.sin(4 * np.pi * f * t) * _env(n, 0.002, 0.08)
        return out * 0.7
    if name == "key":  # one keystroke
        n = int(0.05 * SR)
        x = _noise(n, seed) * _env(n, 0.0005, 0.008)
        t = np.arange(n) / SR
        x += 0.4 * np.sin(2 * np.pi * rng.uniform(1800, 2600) * t) * _env(n, 0.0005, 0.004)
        return x * rng.uniform(0.25, 0.45)
    if name == "typing":
        out = np.zeros(int(1.6 * SR), np.float32)
        t = 0.0
        k = 0
        while t < 1.45:
            c = sfx("key", seed * 100 + k)
            i = int(t * SR)
            out[i:i + len(c)] += c[: len(out) - i]
            t += rng.uniform(0.06, 0.16)
            k += 1
        return out
    if name == "blip":  # UI tick for text and nodes
        n = int(0.12 * SR)
        t = np.arange(n) / SR
        f = 1400 + 900 * t / t[-1]
        return 0.35 * np.sin(2 * np.pi * np.cumsum(f) / SR) * _env(n, 0.001, 0.035)
    if name == "whoosh":
        n = int(0.7 * SR)
        x = _noise(n, seed)
        k = 0.02 + 0.25 * np.sin(np.linspace(0, np.pi, n)) ** 2
        y = np.empty_like(x)
        acc = 0.0
        for i in range(n):
            acc += k[i] * (x[i] - acc)
            y[i] = acc
        return y * np.sin(np.linspace(0, np.pi, n)) ** 1.5 * 1.1
    if name == "hit":  # low impact under big titles
        n = int(0.9 * SR)
        t = np.arange(n) / SR
        f = 70 * np.exp(-t * 3) + 38
        x = np.sin(2 * np.pi * np.cumsum(f) / SR) * _env(n, 0.002, 0.28)
        x += 0.25 * _lp(_noise(n, seed), 0.08) * _env(n, 0.001, 0.05)
        return x * 0.8
    if name == "glitch":
        n = int(0.32 * SR)
        x = _noise(n, seed)
        step = 1
        out = np.empty_like(x)
        i = 0
        while i < n:
            step = int(rng.integers(20, 400))
            out[i:i + step] = x[i] * rng.choice([0, 0.6, 1])
            i += step
        t = np.arange(n) / SR
        out += 0.3 * np.sign(np.sin(2 * np.pi * 180 * t)) * (rng.random(n) > 0.6)
        return out * 0.35 * _env(n, 0.001, 0.2)
    if name == "riser":  # short tension rise into a reveal
        n = int(1.4 * SR)
        t = np.arange(n) / SR
        f = 200 + 900 * (t / t[-1]) ** 2
        x = 0.25 * np.sin(2 * np.pi * np.cumsum(f) / SR) + 0.25 * _lp(_noise(n, seed), 0.3)
        return x * (t / t[-1]) ** 2
    if name == "close":  # laptop lid
        n = int(0.25 * SR)
        x = _lp(_noise(n, seed), 0.15) * _env(n, 0.001, 0.03) * 1.6
        t = np.arange(n) / SR
        return x + 0.4 * np.sin(2 * np.pi * 110 * t) * _env(n, 0.001, 0.05)
    raise KeyError(name)


SFX_GAIN = {"ping": 0.22, "typing": 0.16, "key": 0.16, "blip": 0.10, "whoosh": 0.20, "hit": 0.32,
            "glitch": 0.16, "riser": 0.14, "close": 0.30}


def build_audio(mod, scenes: list[Scene], assets: Path):
    asr = json.loads((assets / "words_asr.json").read_text()) if (assets / "words_asr.json").exists() else {}
    voice, t = [], getattr(mod, "LEAD", 0.8)
    voice.append(np.zeros(int(t * SR), np.float32))
    for sc in scenes:
        if sc is not scenes[0]:
            voice.append(np.zeros(int(sc.pre * SR), np.float32))
            t += sc.pre
        x = _read_wav(assets / sc.vo)
        sc.start, sc.dur = t, len(x) / SR
        words = asr.get(sc.vo, [])
        if words:
            sc.words = align_words(sc.text, words, t, sc.dur)
        else:  # even spread fallback
            ws = sc.text.split()
            sc.words = [(t + sc.dur * i / len(ws), t + sc.dur * (i + 1) / len(ws), w) for i, w in enumerate(ws)]
        voice.append(x)
        t += sc.dur
    speech_end = t
    total = t + getattr(mod, "TAIL", 4.0)
    voice.append(np.zeros(int((total - t) * SR) + SR, np.float32))
    v = np.concatenate(voice)[: int(total * SR)]
    resolve(scenes, total)
    return v, speech_end, total


def mix_sfx(v: np.ndarray, cues: list):
    out = v.copy()
    for k, (t, name) in enumerate(cues):
        s = sfx(name, k) * SFX_GAIN.get(name, 0.2)
        i = int(t * SR)
        if i >= len(out):
            continue
        out[i:i + len(s)] += s[: len(out) - i]
    peak = np.abs(out).max()
    if peak > 0.98:
        out *= 0.98 / peak
    return out


def write_wav(x: np.ndarray, path: str):
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())


# ================================================================ drawing helpers
class Ctx:
    def __init__(self, mod, assets: Path, W: int):
        self.mod, self.assets, self.W, self.H = mod, assets, W, W * 16 // 9
        self.S = W / BW
        self.cache: OrderedDict = OrderedDict()
        self.misc: dict = {}

    def px(self, v):
        return int(round(v * self.S))

    # ------------------------------------------------ sources
    def image(self, name: str) -> Image.Image:
        if name in self.cache:
            self.cache.move_to_end(name)
            return self.cache[name]
        im = None
        for d in ("img4k", "img"):
            p = self.assets / d / name
            if p.exists():
                im = Image.open(p).convert("RGB")
                break
        if im is None:
            im = self.placeholder(name)
        # keep only the resolution this output needs (zoom up to ~2.4x)
        need = int(self.H * 2.4)
        if im.height > need:
            im = im.resize((int(im.width * need / im.height), need), Image.LANCZOS)
        self.cache[name] = im
        while len(self.cache) > 3:
            self.cache.popitem(last=False)
        return im

    def placeholder(self, name: str) -> Image.Image:
        im = Image.new("RGB", (900, 1600), (24, 26, 32))
        d = ImageDraw.Draw(im)
        d.rectangle((30, 30, 870, 1570), outline=(90, 90, 98), width=4)
        d.text((70, 760), f"missing: {name}", font=R.head(40, 800), fill=(250, 204, 21))
        return im

    def screen(self, name: str) -> Image.Image:
        key = "screen:" + name
        if key in self.misc:
            return self.misc[key]
        p = None
        for ext in (".png", ".jpg", ".jpeg", ".webp"):
            q = self.assets / "screens" / (name + ext)
            if q.exists():
                p = q
                break
        if p is None:
            fallback = getattr(self.mod, "SCREEN_FALLBACK", {}).get(name)
            p = (R.ROOT / fallback) if fallback else None
        if p and p.exists():
            im = Image.open(p).convert("RGB")
        else:
            im = Image.new("RGB", (1600, 1000), (18, 20, 26))
            d = ImageDraw.Draw(im)
            d.rectangle((8, 8, 1592, 992), outline=(250, 204, 21), width=6)
            d.text((60, 430), "REAL SCREENSHOT NEEDED", font=R.head(80, 800), fill=(250, 204, 21))
            d.text((60, 540), f"assets/{self.mod.ID}/screens/{name}.png", font=R.body(46, 500), fill=(220, 220, 225))
        self.misc[key] = im
        return im

    def video_frame(self, spec: str, t: float) -> Image.Image:
        path, *rest = spec.split("@")
        start = float(rest[0]) if rest else 0.0
        key = "vid:" + path
        if key not in self.misc:
            frames_dir = Path(tempfile.gettempdir()) / ("cine_" + re.sub(r"\W", "_", path))
            if not frames_dir.exists() or not any(frames_dir.iterdir()):
                frames_dir.mkdir(parents=True, exist_ok=True)
                ff = __import__("imageio_ffmpeg").get_ffmpeg_exe()
                subprocess.run([ff, "-loglevel", "error", "-ss", str(start), "-t", "6", "-i", str(R.ROOT / path),
                                "-vf", f"fps={FPS}", "-q:v", "2", str(frames_dir / "f%04d.jpg")], check=True)
            self.misc[key] = sorted(frames_dir.glob("f*.jpg"))
        frames = self.misc[key]
        i = min(len(frames) - 1, max(0, int(t * FPS)))
        return Image.open(frames[i]).convert("RGB")

    # ------------------------------------------------ fonts and text layers
    def font(self, kind: str, size: int, weight: int = 800):
        return R.font(kind, self.px(size), weight)

    def text_layer(self, text: str, size: int, color, glow=True, weight=800, track=0.035) -> Image.Image:
        key = ("txt", text, size, color, glow, weight, track)
        if key in self.misc:
            return self.misc[key]
        f = self.font("head", size, weight)
        tr = self.px(size) * track
        widths = [f.getlength(c) for c in text]
        w = int(sum(widths) + tr * (len(text) - 1)) + 2
        h = int(self.px(size) * 1.35)
        pad = self.px(40)
        lay = Image.new("RGBA", (w + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
        d = ImageDraw.Draw(lay)
        x = pad
        for c, cw in zip(text, widths):
            d.text((x, pad + h / 2), c, font=f, fill=color + (255,), anchor="lm")
            x += cw + tr
        if glow:
            a = lay.split()[3]
            g = a.filter(ImageFilter.GaussianBlur(self.px(14)))
            glow_l = Image.new("RGBA", lay.size, color + (0,))
            glow_l.putalpha(g.point(lambda v: int(v * 0.85)))
            shadow = Image.new("RGBA", lay.size, (0, 0, 0, 0))
            shadow.putalpha(a.filter(ImageFilter.GaussianBlur(self.px(6))).point(lambda v: int(v * 0.8)))
            base = Image.new("RGBA", lay.size, (0, 0, 0, 0))
            base.alpha_composite(shadow)
            base.alpha_composite(glow_l)
            base.alpha_composite(lay)
            lay = base
        self.misc[key] = lay
        return lay

    def vignette(self) -> Image.Image:
        if "vig" not in self.misc:
            small = np.zeros((192, 108), np.float32)
            yy, xx = np.mgrid[0:192, 0:108]
            r = np.sqrt(((xx - 54) / 54) ** 2 + ((yy - 96) / 96) ** 2 * 0.9)
            small = np.clip(1.08 - 0.42 * r ** 2.2, 0.35, 1.0)
            m = Image.fromarray((small * 255).astype(np.uint8)).resize((self.W, self.H), Image.BICUBIC)
            self.misc["vig"] = Image.merge("RGB", (m, m, m))
        return self.misc["vig"]

    def grain(self, i: int) -> Image.Image:
        key = ("grain", i % 6)
        if key not in self.misc:
            w, h = self.W // 2, self.H // 2
            n = (128 + np.random.default_rng(i % 6).normal(0, 9, (h, w))).clip(0, 255).astype(np.uint8)
            g = Image.fromarray(n).resize((self.W, self.H), Image.NEAREST)
            self.misc[key] = Image.merge("RGB", (g, g, g))
        return self.misc[key]


def ease(t):
    return R.ease_in_out(R.clamp(t))


def camera_crop(ctx: Ctx, im: Image.Image, cam, p: float, shake=(0.0, 0.0)) -> Image.Image:
    (x0, y0, z0), (x1, y1, z1) = cam
    q = ease(p) if abs(z1 - z0) > 0.4 else p  # big moves ease, gentle drifts stay linear (feels like a dolly)
    cx, cy, z = x0 + (x1 - x0) * q, y0 + (y1 - y0) * q, z0 + (z1 - z0) * q
    ar = ctx.W / ctx.H
    ch = im.height / z
    cw = ch * ar
    if cw > im.width:
        cw = im.width / z * 1.0
        ch = cw / ar
    l = min(max(0, cx * im.width - cw / 2 + shake[0] * im.width), im.width - cw)
    t = min(max(0, cy * im.height - ch / 2 + shake[1] * im.height), im.height - ch)
    return im.resize((ctx.W, ctx.H), Image.BILINEAR, box=(l, t, l + cw, t + ch))


def cam_point(ctx: Ctx, im_size, cam, p: float, fx: float, fy: float):
    """Screen position (pixels) of an image point under the shot camera."""
    (x0, y0, z0), (x1, y1, z1) = cam
    q = ease(p) if abs(z1 - z0) > 0.4 else p
    cx, cy, z = x0 + (x1 - x0) * q, y0 + (y1 - y0) * q, z0 + (z1 - z0) * q
    iw, ih = im_size
    ch = ih / z
    cw = ch * ctx.W / ctx.H
    l = min(max(0, cx * iw - cw / 2), iw - cw)
    t = min(max(0, cy * ih - ch / 2), ih - ch)
    return (fx * iw - l) / cw * ctx.W, (fy * ih - t) / ch * ctx.H


def rounded_mask(size, r):
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size[0] - 1, size[1] - 1), r, fill=255)
    return m


def panel_layer(ctx: Ctx, shot_img: Image.Image, width: int, tilt: float = 0.0, cache: bool = True) -> Image.Image:
    """Screenshot as a floating glass panel: rounded, thin cyan rim, soft glow; optional perspective tilt.

    cache=False for zooming shots: their width changes every frame, and caching one 4K RGBA layer
    per width ran a render worker out of memory."""
    key = ("panel", id(shot_img), width, tilt)
    if key in ctx.misc:
        return ctx.misc[key]
    h = int(width * shot_img.height / shot_img.width)
    r = ctx.px(22)
    body = shot_img.resize((width, h), Image.LANCZOS).convert("RGBA")
    body.putalpha(rounded_mask((width, h), r))
    pad = ctx.px(60)
    lay = Image.new("RGBA", (width + 2 * pad, h + 2 * pad), (0, 0, 0, 0))
    glow = Image.new("L", lay.size, 0)
    ImageDraw.Draw(glow).rounded_rectangle((pad, pad, pad + width, pad + h), r, fill=150)
    glow = glow.filter(ImageFilter.GaussianBlur(ctx.px(26)))
    gl = Image.new("RGBA", lay.size, CYAN + (0,))
    gl.putalpha(glow)
    lay.alpha_composite(gl)
    lay.alpha_composite(body, (pad, pad))
    ImageDraw.Draw(lay).rounded_rectangle((pad, pad, pad + width - 1, pad + h - 1), r,
                                          outline=CYAN + (170,), width=max(2, ctx.px(2)))
    if tilt:
        w2, h2 = lay.size
        d = tilt * h2
        # perspective: right edge shorter (panel turned toward the character on the right)
        src = [(0, 0), (w2, 0), (w2, h2), (0, h2)]
        dst = [(0, 0), (w2, d), (w2, h2 - d), (0, h2)]
        coeffs = _persp(dst, src)
        lay = lay.transform(lay.size, Image.PERSPECTIVE, coeffs, Image.BICUBIC)
    if cache:
        ctx.misc[key] = lay
    return lay


def _persp(pa, pb):
    A = []
    for (x, y), (u, v) in zip(pa, pb):
        A.append([x, y, 1, 0, 0, 0, -u * x, -u * y])
        A.append([0, 0, 0, x, y, 1, -v * x, -v * y])
    A = np.array(A, dtype=np.float64)
    B = np.array([c for p in pb for c in p], dtype=np.float64)
    return np.linalg.solve(A, B).tolist()


def paste_scaled(img: Image.Image, lay: Image.Image, cx: float, cy: float, scale: float = 1.0, alpha: float = 1.0):
    if alpha <= 0.01:
        return
    if abs(scale - 1) > 0.003:
        lay = lay.resize((max(1, int(lay.width * scale)), max(1, int(lay.height * scale))), Image.BILINEAR)
    if alpha < 0.999:
        a = lay.split()[3].point(lambda v: int(v * alpha))
        lay = lay.copy()
        lay.putalpha(a)
    img.paste(lay, (int(cx - lay.width / 2), int(cy - lay.height / 2)), lay)


# ================================================================ transitions
def glitch(ctx: Ctx, im: Image.Image, amt: float, seed: int) -> Image.Image:
    if amt <= 0:
        return im
    rng = np.random.default_rng(seed)
    a = np.asarray(im).copy()
    h = a.shape[0]
    for _ in range(int(6 + 10 * amt)):
        y = int(rng.integers(0, h - 10))
        hh = int(rng.integers(ctx.px(6), ctx.px(70)))
        dx = int(rng.integers(-ctx.px(90), ctx.px(90)) * amt)
        a[y:y + hh] = np.roll(a[y:y + hh], dx, axis=1)
    sh = int(ctx.px(14) * amt)
    if sh:
        a[:, :, 0] = np.roll(a[:, :, 0], sh, axis=1)
        a[:, :, 2] = np.roll(a[:, :, 2], -sh, axis=1)
    return Image.fromarray(a)


def whip_blur(ctx: Ctx, im: Image.Image, amt: float) -> Image.Image:
    if amt <= 0.02:
        return im
    k = max(1, int(ctx.px(60) * amt))
    small = im.resize((im.width // 4, im.height // 4), Image.BILINEAR)
    small = small.filter(ImageFilter.BoxBlur(0)).filter(ImageFilter.Kernel((5, 5), [0] * 10 + [1] * 5 + [0] * 10, 5)) if k else small
    for _ in range(min(6, k // 6)):
        small = small.filter(ImageFilter.Kernel((5, 5), [0] * 10 + [1] * 5 + [0] * 10, 5))
    return Image.blend(im, small.resize(im.size, Image.BILINEAR), min(1.0, amt * 1.2))


TR_DUR = {"cut": 0.0, "fade": 0.45, "flash": 0.35, "whip": 0.28, "glitch": 0.3, "black": 0.6}


# ================================================================ the frame
class Episode:
    def __init__(self, mod, W: int):
        self.mod = mod
        self.assets = HERE / "assets" / mod.ID
        self.ctx = Ctx(mod, self.assets, W)
        self.scenes: list[Scene] = mod.SCENES
        self.voice, self.speech_end, self.total = build_audio(mod, self.scenes, self.assets)
        self.shots = [sh for sc in self.scenes for sh in sc.shots]
        self.fx = [f for sc in self.scenes for f in sc.fx] + list(getattr(mod, "GLOBAL_FX", lambda e: [])(self))
        self.words = [w for sc in self.scenes for w in sc.words]
        self.captions = self._caption_chunks()

    # ------------------------------------------------ captions: short phrases, broken at punctuation
    def _caption_chunks(self):
        out = []
        fnt = R.font("body", 60, 700)  # measured in layout px, same at every resolution
        max_w = BW * 0.86
        for sc in self.scenes:
            cur = []
            for i, (t0, t1, w) in enumerate(sc.words):
                if cur and fnt.getlength(" ".join(x[2] for x in cur + [(t0, t1, w)])) > max_w:
                    out.append(cur)
                    cur = []
                cur.append((t0, t1, w))
                end_here = re.search(r"[.,?!;:]$", w) or len(cur) >= 4 or i == len(sc.words) - 1
                if end_here and not (len(cur) == 1 and len(re.sub(r"\W", "", w)) <= 3 and i < len(sc.words) - 1
                                     and not re.search(r"[.?!]$", w)):
                    out.append(cur)
                    cur = []
            if cur:
                out.append(cur)
        chunks = []
        for k, c in enumerate(out):
            nxt = out[k + 1][0][0] if k + 1 < len(out) else c[-1][1] + 0.6
            chunks.append((c[0][0], min(nxt, c[-1][1] + 0.6), c))
        return chunks

    def word_time(self, vo: str, word: str, nth: int = 1) -> float:
        sc = next(s for s in self.scenes if s.vo == vo)
        t = sc.start
        for _ in range(nth):
            t = find_word(sc, word, t) + 1e-3
        return t - 1e-3

    def sound_cues(self):
        cues = list(getattr(self.mod, "SOUND", lambda e: [])(self))
        for sh in self.shots:
            if sh.tr in ("whip", "flash"):
                cues.append((sh.start - 0.18, "whoosh"))
            if sh.tr == "glitch":
                cues.append((sh.start - 0.05, "glitch"))
        for f in self.fx:
            if f.sound:
                cues.append((f.start, f.sound))
            elif f.kind == "title":
                cues.append((f.start, "glitch" if f.style == "glitch" else "hit"))
            elif f.kind == "tag":
                cues.append((f.start, "blip"))
        return cues

    # ------------------------------------------------ base picture of one shot at time T
    def shot_frame(self, sh: Shot, T: float) -> Image.Image:
        ctx = self.ctx
        dur = max(0.01, sh.end - sh.start)
        p = R.clamp((T - sh.start) / dur)
        shake = (0.0, 0.0)
        if sh.shake:
            k = R.clamp((T - sh.start) / 0.35)
            amp = sh.shake * (1 - k) ** 2 / BW
            shake = (amp * math.sin(T * 91), amp * math.cos(T * 77))
        if sh.src == "black":
            return Image.new("RGB", (ctx.W, ctx.H), (0, 0, 0))
        if sh.src.startswith("video:"):
            fr = ctx.video_frame(sh.src[6:], T - sh.start)
            img = Image.new("RGB", (ctx.W, ctx.H), (0, 0, 0))
            z = sh.cam[0][2] + (sh.cam[1][2] - sh.cam[0][2]) * ease(p)
            side = int(ctx.W * 0.95 * z)
            img.paste(fr.resize((side, side), Image.BICUBIC), ((ctx.W - side) // 2, int(ctx.H * sh.cam[0][1]) - side // 2))
            return img
        if sh.src.startswith("screen:"):
            return self.screen_frame(sh, T, p)
        im = ctx.image(sh.src)
        img = camera_crop(ctx, im, sh.cam, p, shake)
        if sh.panel:
            self.draw_present_panel(img, sh, T, p)
        return img

    def screen_frame(self, sh: Shot, T: float, p: float) -> Image.Image:
        """Real product screenshot on a dark cinematic backdrop, slow push and pan across it."""
        ctx = self.ctx
        name = sh.src[7:]
        bgk = ("screenbg", getattr(self.mod, "SCREEN_BG", ""))
        if bgk not in ctx.misc:
            bgsrc = ctx.image(self.mod.SCREEN_BG) if getattr(self.mod, "SCREEN_BG", "") else Image.new("RGB", (9, 16))
            bg = bgsrc.resize((ctx.W // 6, ctx.H // 6), Image.BILINEAR).filter(ImageFilter.GaussianBlur(6))
            bg = Image.blend(bg, Image.new("RGB", bg.size, (4, 8, 16)), 0.6).resize((ctx.W, ctx.H), Image.BICUBIC)
            ctx.misc[bgk] = bg
        img = ctx.misc[bgk].copy()
        shot_img = ctx.screen(name)
        (x0, y0, z0), (x1, y1, z1) = sh.cam
        q = ease(p)
        cx, cy, z = x0 + (x1 - x0) * q, y0 + (y1 - y0) * q, z0 + (z1 - z0) * q
        # z = how many screen widths the screenshot spans; (cx, cy) = screenshot point placed at frame centre
        width = int(ctx.W * 0.92 * z)
        lay = panel_layer(ctx, shot_img, width, cache=False)
        pad = ctx.px(60)
        h = lay.height - 2 * pad
        ox = ctx.W / 2 - (pad + cx * width)
        oy = ctx.H * 0.47 - (pad + cy * h)
        # entry: rise + fade
        k = ease(R.clamp((T - sh.start) / 0.45))
        oy += (1 - k) * ctx.px(80)
        a = lay if k >= 0.999 else lay.copy()
        if k < 0.999:
            a.putalpha(lay.split()[3].point(lambda v: int(v * k)))
        img.paste(a, (int(ox), int(oy)), a)
        return img

    def draw_present_panel(self, img: Image.Image, sh: Shot, T: float, p: float):
        """Screenshot floating in the empty space next to the character (p2_10)."""
        ctx = self.ctx
        name, (fx, fy, fw), tilt = sh.panel
        shot_img = ctx.screen(name)
        lay = panel_layer(ctx, shot_img, int(ctx.W * fw), tilt)
        k = ease(R.clamp((T - sh.start - 0.15) / 0.6))
        bob = math.sin(T * 1.6) * ctx.px(6)
        paste_scaled(img, lay, ctx.W * fx, ctx.H * fy + bob + (1 - k) * ctx.px(60), 0.92 + 0.08 * k + 0.03 * p, k)

    # ------------------------------------------------ overlays
    def draw_fx(self, img: Image.Image, T: float, base_shot: Shot):
        ctx = self.ctx
        d = ImageDraw.Draw(img)
        for f in self.fx:
            if not (f.start <= T < f.end + 0.4):
                continue
            age, left = T - f.start, f.end - T
            out_a = R.clamp(left / 0.35 + 1) if left < 0 else 1.0
            if f.kind == "title":
                self.draw_title(img, f, age, left)
            elif f.kind == "tag":
                k = ease(R.clamp(age / 0.25)) * (R.clamp((left + 0.3) / 0.3) if left < 0 else 1)
                lay = self.tag_layer(f.text, f.color)
                paste_scaled(img, lay, ctx.W * f.pos[0], ctx.H * f.pos[1] + (1 - k) * ctx.px(18), 1.0, k)
            elif f.kind == "pulse":
                if base_shot.src != f.text:  # pulse is pinned to a point of one picture
                    continue
                im = ctx.image(base_shot.src)
                dur = max(0.01, base_shot.end - base_shot.start)
                x, y = cam_point(ctx, im.size, base_shot.cam, R.clamp((T - base_shot.start) / dur), *f.pos)
                da = ImageDraw.Draw(img, "RGBA")
                grow = ease(R.clamp(age / 0.4))
                for ring in range(3):
                    ph = ((age * 0.7 + ring / 3) % 1.0)
                    r = ctx.px((30 + 170 * ph) * grow)
                    a = int(230 * (1 - ph) * out_a)
                    da.ellipse((x - r, y - r, x + r, y + r), outline=f.color + (a,),
                               width=max(2, ctx.px(5 * (1 - ph) + 1)))
                rc = ctx.px(16 * grow)
                da.ellipse((x - rc, y - rc, x + rc, y + rc), outline=f.color + (int(255 * out_a),), width=max(2, ctx.px(4)))
            elif f.kind == "timeline":
                self.draw_timeline(img, f, T)

    def tag_layer(self, text, color):
        key = ("tag", text, color)
        ctx = self.ctx
        if key in ctx.misc:
            return ctx.misc[key]
        f = ctx.font("head", 34, 700)
        tw = int(f.getlength(text))
        padx, pady = ctx.px(26), ctx.px(16)
        w, h = tw + 2 * padx + ctx.px(30), ctx.px(34) + 2 * pady
        lay = Image.new("RGBA", (w + ctx.px(20), h + ctx.px(20)), (0, 0, 0, 0))
        d = ImageDraw.Draw(lay)
        o = ctx.px(10)
        d.rounded_rectangle((o, o, o + w, o + h), ctx.px(10), fill=(6, 14, 24, 205), outline=color + (230,), width=max(2, ctx.px(2)))
        dot = ctx.px(8)
        d.ellipse((o + padx - dot // 2, o + h / 2 - dot, o + padx + dot * 1.5, o + h / 2 + dot), fill=color + (255,))
        d.text((o + padx + ctx.px(30), o + h / 2), text, font=f, fill=WHITE + (255,), anchor="lm")
        ctx.misc[key] = lay
        return lay

    def draw_title(self, img: Image.Image, f: Fx, age: float, left: float):
        ctx = self.ctx
        lines = f.text.split("|")
        size = f.size
        # fit width
        while True:
            widest = max(self.ctx.text_layer(l, size, f.color).width for l in lines)
            if widest <= ctx.W * 0.98 or size < 40:
                break
            size -= 6
        lays = [ctx.text_layer(l, size, f.color) for l in lines]
        lh = ctx.px(size * 1.12)
        y0 = ctx.H * f.pos[1] - (len(lines) - 1) * lh / 2
        out = R.clamp((left + 0.35) / 0.35) if left < 0 else 1.0
        for i, lay in enumerate(lays):
            a_age = age - i * 0.12
            if a_age < 0:
                continue
            if f.style == "slam":
                k = R.clamp(a_age / 0.22)
                scale = 1.0 + 0.35 * (1 - R.ease_out(k)) + 0.02 * R.clamp(age / 3)
                alpha = R.ease_out(k) * out
            elif f.style == "soft":
                k = R.clamp(a_age / 0.6)
                scale = 0.97 + 0.03 * ease(k) + 0.015 * R.clamp(age / 3)
                alpha = ease(k) * out
            elif f.style == "glitch":
                k = R.clamp(a_age / 0.15)
                scale, alpha = 1.0, k * out
            else:  # type: reveal left to right
                scale, alpha = 1.0, out
                n = R.clamp(a_age / max(0.25, 0.045 * len(lines[i])))
                w = int(lay.width * n)
                lay = lay.crop((0, 0, max(1, w), lay.height)).crop((0, 0, lay.width, lay.height))
            paste_scaled(img, lay, ctx.W * f.pos[0], y0 + i * lh, scale, alpha)
        if f.style == "glitch" and age < 0.5:
            box = (0, int(y0 - lh), ctx.W, int(y0 + len(lines) * lh))
            region = img.crop(box)
            img.paste(glitch(ctx, region, 1 - age / 0.5, int(age * 60)), box[:2])

    def draw_timeline(self, img: Image.Image, f: Fx, T: float):
        """Customer journey nodes lighting up word by word; the last one breaks (red)."""
        ctx = self.ctx
        d = ImageDraw.Draw(img, "RGBA")
        n = len(f.items)
        y = ctx.H * f.pos[1]
        x0, x1 = ctx.W * 0.12, ctx.W * 0.88
        xs = [x0 + (x1 - x0) * i / (n - 1) for i in range(n)]
        out = R.clamp((f.end + 0.4 - T) / 0.4)
        # panel
        d.rounded_rectangle((ctx.px(40), y - ctx.px(120), ctx.W - ctx.px(40), y + ctx.px(130)), ctx.px(26),
                            fill=(4, 10, 18, int(190 * out)), outline=CYAN + (int(90 * out),), width=max(1, ctx.px(2)))
        fnt = ctx.font("head", 30, 700)
        lit_x = x0
        for i, (label, ts) in enumerate(f.items):
            on = T >= ts
            k = R.clamp((T - ts) / 0.3)
            last = i == n - 1
            col = (RED if last else CYAN) if on else (90, 100, 115)
            if i and on:
                seg = R.ease_out(k)
                xa, xb = xs[i - 1], xs[i - 1] + (xs[i] - xs[i - 1]) * seg
                if last:  # dashed, broken line into the last node
                    xx = xa
                    while xx < xb:
                        d.line((xx, y, min(xx + ctx.px(14), xb), y), fill=RED + (int(255 * out),), width=ctx.px(5))
                        xx += ctx.px(26)
                else:
                    d.line((xa, y, xb, y), fill=CYAN + (int(255 * out),), width=ctx.px(5))
            r = ctx.px(16 + 10 * (1 - k) * on)
            d.ellipse((xs[i] - r, y - r, xs[i] + r, y + r), fill=col + (int(255 * out),))
            if on and last:
                rr = ctx.px(14)
                d.line((xs[i] - rr, y - rr, xs[i] + rr, y + rr), fill=(255, 255, 255, int(255 * out)), width=ctx.px(5))
                d.line((xs[i] - rr, y + rr, xs[i] + rr, y - rr), fill=(255, 255, 255, int(255 * out)), width=ctx.px(5))
            for j, part in enumerate(label.split("\n")):
                d.text((xs[i], y + ctx.px(50 + 36 * j)), part, font=fnt, anchor="mm",
                       fill=(WHITE if on else (120, 128, 140)) + (int(255 * out),))

    def draw_caption(self, img: Image.Image, T: float):
        ctx = self.ctx
        if any(f.kind == "caption_off" and f.start <= T < f.end for f in self.fx):
            return
        cur = next((c for c in self.captions if c[0] <= T < c[1]), None)
        if not cur:
            return
        _, _, words = cur
        hl = getattr(self.mod, "HIGHLIGHT", set())
        f = ctx.font("body", 60, 700)
        space = f.getlength(" ")
        widths = [f.getlength(w) for _, _, w in words]
        total = sum(widths) + space * (len(words) - 1)
        x = (ctx.W - total) / 2
        y = ctx.H * (getattr(self.mod, "CAPTION_Y", 1395) / BH)
        lay = Image.new("RGBA", img.size, (0, 0, 0, 0))
        d = ImageDraw.Draw(lay)
        for (t0, _, w), ww in zip(words, widths):
            said = T >= t0
            bare = re.sub(r"[^\w']", "", w.lower())
            col = CYAN if (bare in hl and said) else (WHITE if said else (200, 200, 205))
            for dx, dy in ((0, ctx.px(3)),):
                d.text((x + dx, y + dy), w, font=f, fill=(0, 0, 0, 200), anchor="ls")
            d.text((x, y), w, font=f, fill=col + (255 if said else 150,), anchor="ls",
                   stroke_width=max(1, ctx.px(2)), stroke_fill=(0, 0, 0, 160))
            x += ww + space
        band = ctx.misc.get("capband")
        if band is None:
            h = ctx.px(260)
            g = np.zeros((h, 1), np.float32)
            yy = np.linspace(-1, 1, h)
            g[:, 0] = 125 * np.clip(1 - yy ** 2, 0, 1) ** 1.3
            band = Image.new("RGBA", (ctx.W, h), (0, 0, 0, 0))
            band.putalpha(Image.fromarray(g.astype(np.uint8)).resize((ctx.W, h)))
            ctx.misc["capband"] = band
        img.paste(band, (0, int(y - ctx.px(20) - band.height / 2)), band)
        img.paste(lay, (0, 0), lay)

    # ------------------------------------------------ compose
    def active_shot(self, T):
        cur = self.shots[0]
        for sh in self.shots:
            if sh.start <= T:
                cur = sh
        return cur

    def frame(self, T: float, i: int = 0) -> Image.Image:
        ctx = self.ctx
        sh = self.active_shot(T)
        img = self.shot_frame(sh, T)
        k = self.shots.index(sh)
        d = TR_DUR.get(sh.tr, 0)
        if k and d and T < sh.start + d:
            prev = self.shots[k - 1]
            q = R.clamp((T - sh.start) / d)
            if sh.tr == "fade":
                img = Image.blend(self.shot_frame(prev, T), img, ease(q))
            elif sh.tr == "black":
                a = self.shot_frame(prev, T) if q < 0.5 else img
                img = Image.blend(a, Image.new("RGB", img.size), 1 - abs(q - 0.5) * 2)
            elif sh.tr == "flash":
                base = self.shot_frame(prev, T) if q < 0.35 else img
                w = 1 - abs(q - 0.35) / 0.65 if q >= 0.35 else q / 0.35
                img = Image.blend(base, Image.new("RGB", img.size, (225, 245, 255)), 0.85 * w)
            elif sh.tr == "whip":
                a = self.shot_frame(prev, T)
                off = int(ctx.W * ease(q))
                canvas = Image.new("RGB", img.size)
                canvas.paste(a, (-off, 0))
                canvas.paste(img, (ctx.W - off, 0))
                img = whip_blur(ctx, canvas, 1 - abs(q - 0.5) * 2)
            elif sh.tr == "glitch":
                base = self.shot_frame(prev, T) if q < 0.5 else img
                img = glitch(ctx, base, 1 - abs(q - 0.5) * 2, i)
        # global fade-in from black at the very start and fade-out at the end card
        self.draw_fx(img, T, sh)
        img = ImageChops.multiply(img, ctx.vignette())
        img = ImageChops.overlay(img, ctx.grain(i))
        self.draw_caption(img, T)
        end_card = getattr(self.mod, "END_CARD", None)
        if end_card and T >= self.total - end_card["dur"]:
            self.draw_end_card(img, T - (self.total - end_card["dur"]), end_card)
        if T < 0.5:
            img = Image.blend(Image.new("RGB", img.size), img, R.clamp(T / 0.5))
        return img

    def draw_end_card(self, img: Image.Image, t: float, card: dict):
        ctx = self.ctx
        k = ease(R.clamp(t / 0.6))
        black = Image.new("RGB", img.size, (6, 7, 9))
        img.paste(Image.blend(img, black, k))
        if "logo" not in ctx.misc:
            lg = Image.open(R.ROOT / card["logo"]).convert("RGBA")
            s = ctx.px(260)
            a = lg.split()[3].resize((s, s), Image.LANCZOS).point(lambda v: 0 if v < 60 else (255 if v > 190 else int((v - 60) * 255 / 130)))
            lay = Image.new("RGBA", (s, s), WHITE + (0,))
            lay.putalpha(a)
            ctx.misc["logo"] = lay
        a2 = ease(R.clamp((t - 0.35) / 0.5))
        paste_scaled(img, ctx.misc["logo"], ctx.W / 2, ctx.H * 0.40, 0.94 + 0.06 * a2, a2)
        paste_scaled(img, ctx.text_layer(card["name"], 92, WHITE, glow=False, weight=800, track=0.02), ctx.W / 2, ctx.H * 0.52,
                     1.0, ease(R.clamp((t - 0.55) / 0.5)))
        paste_scaled(img, ctx.text_layer(card["url"], 46, CYAN, glow=False, weight=600, track=0.04), ctx.W / 2, ctx.H * 0.585,
                     1.0, ease(R.clamp((t - 0.8) / 0.5)))


# ================================================================ output
def load(path: Path):
    return R.load_video(path)


def encode_segment(args):
    path, W, a, b, out = args
    ep = Episode(load(Path(path)), W)
    ff = __import__("imageio_ffmpeg").get_ffmpeg_exe()
    proc = subprocess.Popen([ff, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
                             "-s", f"{ep.ctx.W}x{ep.ctx.H}", "-r", str(FPS), "-i", "-",
                             "-c:v", "libx264", "-preset", "medium", "-crf", "17", "-threads", "1",
                             # 4K frames are 12 MB each: a short lookahead keeps two encoders inside 4 GB RAM
                             "-rc-lookahead", "6", "-refs", "2", "-bf", "2",
                             "-pix_fmt", "yuv420p", "-profile:v", "high", out], stdin=subprocess.PIPE)
    for i in range(a, b):
        proc.stdin.write(ep.frame(i / FPS, i).tobytes())
        if (i - a) % 150 == 0:
            print(f"  [{a}-{b}] frame {i}", flush=True)
    proc.stdin.close()
    proc.wait()
    return out


def main():
    p = Path(sys.argv[1])
    args = sys.argv[2:]
    W = 1080
    if "--res" in args:
        W = int(args[args.index("--res") + 1]) * 1 if int(args[args.index("--res") + 1]) < 3000 else 2160
        W = 2160 if W >= 2000 else 1080
    mod = load(p)
    out_dir = R.OUT / mod.ID
    out_dir.mkdir(parents=True, exist_ok=True)
    if "--preview" in args:
        ep = Episode(mod, 1080)
        ts = [float(x) for x in args[args.index("--preview") + 1:] if re.match(r"^[\d.]+$", x)]
        for T in ts or [1.0]:
            q = out_dir / f"preview_{T:05.2f}.jpg"
            ep.frame(T, int(T * FPS)).save(q, quality=88)
            print(q)
        return
    if "--sheet" in args:
        ep = Episode(mod, 1080)
        step = 1.0
        times = [i * step + 0.5 for i in range(int(ep.total / step))]
        cols, tw, th = 10, 216, 384
        rows = math.ceil(len(times) / cols)
        sh = Image.new("RGB", (cols * tw, rows * th), (60, 0, 0))
        for i, T in enumerate(times):
            fr = ep.frame(T, int(T * FPS)).resize((tw - 4, th - 4), Image.BILINEAR)
            ImageDraw.Draw(fr).text((6, 4), f"{T:.1f}", font=R.head(22, 800), fill=(250, 204, 21))
            sh.paste(fr, ((i % cols) * tw, (i // cols) * th))
        q = out_dir / "sheet.jpg"
        sh.save(q, quality=82)
        print(q, f"total {ep.total:.1f}s, speech ends {ep.speech_end:.1f}s")
        for sc in ep.scenes:
            print(f"  {sc.vo} {sc.start:6.2f}-{sc.start + sc.dur:6.2f}  " + " | ".join(
                f"{s.src}@{s.start:.2f}" for s in sc.shots))
        return

    # full render: audio + 2 parallel video segments, then concat + mux
    ep = Episode(mod, 1080)
    total = ep.total
    audio = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    write_wav(mix_sfx(ep.voice, ep.sound_cues()), audio)
    del ep
    n = int(math.ceil(total * FPS))
    workers = int(os.environ.get("CINE_WORKERS", "2"))
    bounds = [n * k // workers for k in range(workers + 1)]
    tmp = Path(tempfile.mkdtemp(prefix="cine_seg_"))
    jobs = [(str(p), W, bounds[k], bounds[k + 1], str(tmp / f"seg{k}.mp4")) for k in range(workers)]
    import multiprocessing as mp
    with mp.get_context("fork").Pool(workers) as pool:
        segs = pool.map(encode_segment, jobs)
    lst = tmp / "list.txt"
    lst.write_text("".join(f"file '{s}'\n" for s in segs))
    ff = __import__("imageio_ffmpeg").get_ffmpeg_exe()
    tag = "4k" if W >= 2000 else "1080"
    mp4 = out_dir / f"{mod.ID}_{tag}.mp4"
    subprocess.run([ff, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-i", audio,
                    "-c:v", "copy", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "192k", "-ar", "48000",
                    "-shortest",
                    "-movflags", "+faststart", str(mp4)], check=True)
    if W >= 2000:  # platform copy at 1080 x 1920 (TikTok / Reels / X / LinkedIn re-encode anyway)
        small = out_dir / f"{mod.ID}_1080.mp4"
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(mp4), "-vf", "scale=1080:1920:flags=lanczos",
                        "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "copy",
                        "-movflags", "+faststart", str(small)], check=True)
        print("wrote", small)
    os.unlink(audio)
    Episode(mod, W).frame(getattr(mod, "COVER_T", 1.5), 0).save(out_dir / "cover.jpg", quality=92)
    print(f"wrote {mp4} ({total:.1f}s)")


if __name__ == "__main__":
    main()

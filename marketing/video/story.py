"""
"Your Life As A ..." story renderer (1080x1920, 30 fps).

    python3 marketing/video/story.py marketing/video/videos/s01_founder.py
    python3 marketing/video/story.py <episode.py> --preview 0.5 4 12
    python3 marketing/video/story.py <episode.py> --sheet      # contact sheet, 1 frame/s
    python3 marketing/video/story.py <episode.py> --prompts    # image prompts -> out/<id>/prompts.md

Format (copied from the reference TikTok we studied, see STORY_SERIES.md):
black screen, a serif series title fixed at the top, one 3:2 illustration in a
band across the middle, and the caption underneath, one word at a time, in the
same serif. Scenes hard-cut. Inside a scene, the picture swaps to a reaction
version on a trigger word. Pictures get a slow push-in (the reference is fully
still; a 4-6 % push keeps the frame alive without changing the look).

An episode file defines ID, TITLE, SCENES (one voice clip each:
assets/<ID>/vo_NN.wav) and END_TEXT. Each Scene has one or more Shots; the first
starts with the scene, later ones start on their `at` word. Images live in
assets/<ID>/img/. A missing image renders as a labelled placeholder card, so
an animatic can be cut before the art exists.
"""
from __future__ import annotations

import array
import math
import os
import re
import subprocess
import sys
import tempfile
import wave
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import render as R  # noqa: E402  (shared helpers: fonts dir, easing, trimmed_clip)

from PIL import Image, ImageDraw, ImageFont  # noqa: E402

W, H, FPS = 1080, 1920, 30
BLACK = (0, 0, 0)
WHITE = (255, 255, 255)

# Layout measured from the reference (576x1024) and scaled x1.875.
TITLE_Y = 455          # centre line of the series title
BAND_TOP, BAND_H = 562, 720   # 3:2 picture band, full width
CAP_Y = 1452           # centre line of the caption (above the 420 px bottom safe zone)
TITLE_SIZE, CAP_SIZE = 66, 86
PUSH = 0.05            # push-in over a shot


# ---------------------------------------------------------------- serif font
def _serif() -> Path:
    dst = R.FONT_DIR / "caslon.ttf"
    if dst.exists():
        return dst
    from fontTools.ttLib import TTFont

    for base in (Path("/tmp/fonts"), R.ROOT / "Frontend/Landing/node_modules/@fontsource"):
        for c in base.glob("*libre-caslon-text*/files/libre-caslon-text-latin-400-normal.woff2"):
            t = TTFont(c)
            t.flavor = None
            t.save(dst)
            return dst
    sys.exit("Libre Caslon Text not found. Run: mkdir -p /tmp/fonts && cd /tmp/fonts && "
             "npm pack @fontsource/libre-caslon-text && mkdir x && tar xzf fontsource-libre-caslon-text-*.tgz -C x "
             "&& mv x/package fontsource-libre-caslon-text")


SERIF = _serif()
_fc: dict = {}


def serif(size: int) -> ImageFont.FreeTypeFont:
    if size not in _fc:
        _fc[size] = ImageFont.truetype(str(SERIF), size)
    return _fc[size]


# ---------------------------------------------------------------- episode model
@dataclass
class Shot:
    image: str              # file name in assets/<ID>/img/
    prompt: str = ""        # what the picture shows (used for --prompts and the placeholder)
    at: str | None = None   # trigger word inside the scene text; None = scene start
    zoom: tuple | None = None  # punch-in: (cx, cy, z) centre as fractions of the image, z = magnification
    move: str = "push"      # push | pan (wide image slides across) | fit (whole image, padded with its corner colour, then push) | still
    start: float = 0.0
    end: float = 0.0


@dataclass
class Scene:
    text: str
    shots: list
    vo: str = ""
    start: float = 0.0
    dur: float = 0.0
    words: list = field(default_factory=list)  # [(t0, t1, "chunk")]


# ---------------------------------------------------------------- word timing
def _tokens(text: str) -> list[str]:
    """Caption chunks: one word each; 1-2 letter words ride with the next word ("a stranger" -> "A", ok; "in the")."""
    raw = text.split()
    out, i = [], 0
    while i < len(raw):
        cur = raw[i]
        while len(re.sub(r"\W", "", cur)) <= 2 and i + 1 < len(raw) and not re.search(r"[.,?!:;]$", cur):
            i += 1
            cur += " " + raw[i]
        out.append(cur)
        i += 1
    return out


def _syll(chunk: str) -> float:
    s = 0.0
    for w in chunk.split():
        bare = re.sub(r"[^\w$]", "", w.lower())
        if re.search(r"\d", bare):
            s += 1.4 * len(re.sub(r"\D", "", bare)) + (1.5 if "$" in bare else 0)
        else:
            s += max(1, len(re.findall(r"[aeiouy]+", bare)) - (1 if bare.endswith("e") and len(bare) > 3 else 0))
    return s + 0.35 * len(chunk.split())


def _voiced_map(clip: array.array, sr: int):
    """Return a function mapping 'fraction of voiced time' -> seconds into the clip."""
    hop = sr // 100
    rms = []
    for k in range(0, len(clip) - hop, hop):
        seg = clip[k:k + hop]
        rms.append(math.sqrt(sum(v * v for v in seg) / hop))
    thr = max(400.0, 0.08 * (sorted(rms)[int(len(rms) * 0.95)] if rms else 1))
    voiced = [r > thr for r in rms]
    # close gaps shorter than 90 ms (stops and plosives inside words)
    n, k = len(voiced), 0
    while k < n:
        if not voiced[k]:
            j = k
            while j < n and not voiced[j]:
                j += 1
            if 0 < k and j < n and (j - k) <= 9:
                for m in range(k, j):
                    voiced[m] = True
            k = j
        else:
            k += 1
    cum, acc = [], 0
    for v in voiced:
        acc += v
        cum.append(acc)
    total = max(1, acc)

    def at(frac: float) -> float:
        target = frac * total
        lo, hi = 0, n - 1
        while lo < hi:
            mid = (lo + hi) // 2
            if cum[mid] < target:
                lo = mid + 1
            else:
                hi = mid
        return lo / 100.0

    return at


def time_words(scene: Scene, clip, sr):
    toks = _tokens(scene.text)
    wts = [_syll(t) for t in toks]
    tot = sum(wts)
    at = _voiced_map(clip, sr)
    acc, starts = 0.0, []
    for w in wts:
        starts.append(scene.start + at(acc / tot))
        acc += w
    starts[0] = scene.start
    ends = starts[1:] + [scene.start + scene.dur]
    scene.words = list(zip(starts, ends, toks))


def time_shots(scene: Scene):
    bare = [re.sub(r"[^\w$']", "", t.lower()) for _, _, t in scene.words]
    k = 0
    for n, shot in enumerate(scene.shots):
        if n == 0 or not shot.at:
            shot.start = scene.start
            continue
        key = shot.at.lower()
        for j in range(k, len(bare)):
            ws = bare[j].split()
            if key in ws or (len(key) >= 4 and any(w.startswith(key) for w in ws)):
                shot.start = scene.words[j][0]
                k = j
                break
        else:
            raise SystemExit(f"trigger word {shot.at!r} not found in scene: {scene.text!r}")
    for a, b in zip(scene.shots, scene.shots[1:] + [None]):
        a.end = b.start if b else scene.start + scene.dur


def build_audio(scenes, vo_dir: Path, gap=0.06, hold=2.4):
    pcm, sr, t = array.array("h"), None, 0.0
    for n, sc in enumerate(scenes, 1):
        path = vo_dir / (sc.vo or f"vo_{n:02d}.wav")
        if path.exists():
            clip, rate = R.trimmed_clip(path)
        else:  # animatic without voice: fake clip sized by syllables
            rate = sr or 24000
            clip = array.array("h", [0] * int(rate * (0.6 + 0.2 * sum(_syll(x) for x in _tokens(sc.text)))))
        sr = sr or rate
        assert rate == sr, "all clips must share a sample rate"
        sc.start, sc.dur = t, len(clip) / sr + gap
        time_words(sc, clip, sr)
        time_shots(sc)
        pcm.extend(clip)
        pcm.extend(array.array("h", [0] * int(gap * sr)))
        t += sc.dur
    pcm.extend(array.array("h", [0] * int(hold * sr)))
    out = tempfile.NamedTemporaryFile(suffix=".wav", delete=False).name
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())
    return out, t, t + hold


# ---------------------------------------------------------------- drawing
_img_cache: dict = {}


def _placeholder(shot: Shot, idx: str) -> Image.Image:
    im = Image.new("RGB", (int(W * (1 + PUSH)) + 2, int(BAND_H * (1 + PUSH)) + 2), (38, 38, 42))
    d = ImageDraw.Draw(im)
    d.rectangle((30, 30, im.width - 30, im.height - 30), outline=(90, 90, 98), width=3)
    f, f2 = R.head(44, 800), R.body(32, 500)
    d.text((70, 70), f"{idx}  {shot.image}", font=f, fill=(250, 204, 21))
    y = 150
    for line in R.wrap(d, shot.prompt or "(no prompt)", f2, im.width - 140)[:12]:
        d.text((70, y), line, font=f2, fill=(220, 220, 225))
        y += 44
    return im


def shot_image(shot: Shot, img_dir: Path, idx: str) -> Image.Image:
    key = (str(img_dir), shot.image, shot.move, shot.zoom)
    if key in _img_cache:
        return _img_cache[key]
    p = img_dir / shot.image
    if not p.exists():
        im = _placeholder(shot, idx)
    else:
        src = Image.open(p).convert("RGB")
        if shot.zoom:  # punch-in: crop a 3:2 window around (cx, cy), clamped inside the picture
            cx, cy, z = shot.zoom
            cw = min(src.width, src.height * 1.5) / z
            ch = cw / 1.5
            l = min(max(0, cx * src.width - cw / 2), src.width - cw)
            t = min(max(0, cy * src.height - ch / 2), src.height - ch)
            src = src.crop((int(l), int(t), int(l + cw), int(t + ch)))
        if shot.move == "fit":  # whole picture visible (e.g. a labelled chart), padded with its own background
            bw, bh = int(W * (1 + PUSH)) + 2, int(BAND_H * (1 + PUSH)) + 2
            s = min(W / src.width, BAND_H / src.height) * (1 + PUSH)
            r = src.resize((int(src.width * s), int(src.height * s)), Image.LANCZOS)
            im = Image.new("RGB", (bw, bh), src.getpixel((2, 2)))
            im.paste(r, ((bw - r.width) // 2, (bh - r.height) // 2))
        elif shot.move == "pan":  # keep the full width, fit the height; we slide across it
            s = BAND_H * (1 + PUSH) / src.height
            im = src.resize((max(W, int(src.width * s)), int(BAND_H * (1 + PUSH)) + 1), Image.LANCZOS)
        else:
            bw, bh = int(W * (1 + PUSH)) + 2, int(BAND_H * (1 + PUSH)) + 2
            s = max(bw / src.width, bh / src.height)
            r = src.resize((int(src.width * s) + 1, int(src.height * s) + 1), Image.LANCZOS)
            l, t = (r.width - bw) // 2, (r.height - bh) // 2
            im = r.crop((l, t, l + bw, t + bh))
    _img_cache[key] = im
    return im


def draw_band(img: Image.Image, shot: Shot, T: float, img_dir: Path, idx: str):
    src = shot_image(shot, img_dir, idx)
    dur = max(0.01, shot.end - shot.start)
    p = R.clamp((T - shot.start) / dur)
    if shot.move == "pan" and src.width > W + 4:
        q = R.ease_in_out(R.clamp((T - shot.start) / min(1.2, dur)))
        x = int((src.width - W) * (1 - q))  # slide from the right end to the left end, then hold
        frame = src.crop((x, 0, x + W, BAND_H))
    elif shot.move == "still":
        frame = src.crop(((src.width - W) // 2, (src.height - BAND_H) // 2,
                          (src.width - W) // 2 + W, (src.height - BAND_H) // 2 + BAND_H))
    else:
        z = 1 + PUSH * p  # linear push-in from 1.0 to 1 + PUSH over the shot
        cw, ch = W * (1 + PUSH) / z, BAND_H * (1 + PUSH) / z
        l, t = (src.width - cw) / 2, (src.height - ch) / 2
        frame = src.resize((W, BAND_H), Image.BILINEAR, box=(l, t, l + cw, t + ch))
    img.paste(frame, (0, BAND_TOP))


def draw_centered(d: ImageDraw.ImageDraw, s: str, y: int, size: int):
    f = serif(size)
    max_w = W - 2 * 120
    while d.textlength(s, font=f) > max_w and size > 40:
        size -= 4
        f = serif(size)
    x = (W - d.textlength(s, font=f)) / 2
    d.text((x, y), s, font=f, fill=WHITE, anchor="lm")


def draw_wrapped(d: ImageDraw.ImageDraw, s: str, y_mid: int, size: int):
    f = serif(size)
    lines = R.wrap(d, s, f, W - 2 * 130)
    lh = int(size * 1.25)
    y = y_mid - (len(lines) - 1) * lh / 2
    for line in lines:
        d.text(((W - d.textlength(line, font=f)) / 2, y), line, font=f, fill=WHITE, anchor="lm")
        y += lh


# ---------------------------------------------------------------- render
def load(path: Path):
    return R.load_video(path)


def render(path: Path, preview=None, sheet=False, prompts=False):
    mod = load(path)
    vid = mod.ID
    assets = HERE / "assets" / vid
    img_dir = assets / "img"
    out_dir = R.OUT / vid
    out_dir.mkdir(parents=True, exist_ok=True)
    scenes: list[Scene] = mod.SCENES

    if prompts:
        lines = [f"# {mod.TITLE}: image prompts ({vid})", "", "Style and character, prepend to every prompt:", "",
                 f"> {mod.STYLE}", "", f"> {mod.CHARACTER}", ""]
        for n, sc in enumerate(scenes, 1):
            lines.append(f"## Scene {n}: \"{sc.text}\"")
            for m, sh in enumerate(sc.shots):
                trig = f" (cuts in on \"{sh.at}\")" if sh.at else ""
                lines.append(f"- `{sh.image}`{trig}: {sh.prompt}")
            lines.append("")
        (out_dir / "prompts.md").write_text("\n".join(lines))
        print(out_dir / "prompts.md")
        return

    audio, speech_end, total = build_audio(scenes, assets)
    shots = [(f"{n}.{m + 1}", sh) for n, sc in enumerate(scenes, 1) for m, sh in enumerate(sc.shots)]
    words = [w for sc in scenes for w in sc.words]
    end_text = getattr(mod, "END_TEXT", "")

    def frame(T):
        img = Image.new("RGB", (W, H), BLACK)
        d = ImageDraw.Draw(img)
        draw_centered(d, mod.TITLE, TITLE_Y, TITLE_SIZE)
        if getattr(mod, "SUBTITLE", ""):
            f = serif(40)
            d.text(((W - d.textlength(mod.SUBTITLE, font=f)) / 2, TITLE_Y + 62), mod.SUBTITLE, font=f,
                   fill=(170, 170, 170), anchor="lm")
        idx, shot = shots[-1]
        for i, s in shots:
            if s.start <= T < s.end:
                idx, shot = i, s
                break
        draw_band(img, shot, T, img_dir, idx)
        if T >= speech_end and end_text:
            draw_wrapped(d, end_text, CAP_Y + 40, 70)
        else:
            cap = next((c for t0, t1, c in words if t0 <= T < t1), "")
            if cap:
                draw_centered(d, cap, CAP_Y, CAP_SIZE)
        return img

    if preview:
        for T in preview:
            p = out_dir / f"preview_{T:05.2f}.jpg"
            frame(T).save(p, quality=85)
            print(p)
        os.unlink(audio)
        return
    if sheet:
        cols, step = 8, 1.0
        times = [i * step for i in range(int(total / step) + 1)]
        tw, th = 270, 480
        rows = math.ceil(len(times) / cols)
        sh = Image.new("RGB", (cols * tw, rows * th), (60, 0, 0))
        for i, T in enumerate(times):
            fr = frame(min(T, total - 0.05)).resize((tw - 4, th - 4))
            ImageDraw.Draw(fr).text((6, 4), f"{T:.0f}s", font=R.head(26, 800), fill=(250, 204, 21))
            sh.paste(fr, ((i % cols) * tw, (i // cols) * th))
        p = out_dir / "sheet.jpg"
        sh.save(p, quality=80)
        print(p, f"({total:.1f}s)")
        os.unlink(audio)
        return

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
        if i % 300 == 0:
            print(f"  frame {i}/{n}", flush=True)
    proc.stdin.close()
    proc.wait()
    os.unlink(audio)
    frame(0.6).save(out_dir / "cover.jpg", quality=90)
    print(f"wrote {mp4} ({total:.1f}s)")
    return mp4


if __name__ == "__main__":
    p = Path(sys.argv[1])
    args = sys.argv[2:]
    if args[:1] == ["--preview"]:
        render(p, preview=[float(x) for x in args[1:]] or [0.5])
    elif args[:1] == ["--sheet"]:
        render(p, sheet=True)
    elif args[:1] == ["--prompts"]:
        render(p, prompts=True)
    else:
        render(p)

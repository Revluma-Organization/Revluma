# Motion-design style ("SaaS ad" look)

Analysis of the four reference videos Splendor shared on 2026-11-18 (Drive folder "SaaS Ad video 1–4").
All four are TikTok downloads (watermark plus the 3–4 s TikTok outro), so the real content is shorter than the files:

| Ref | Product | Content length | Format | Palette | Voice |
|---|---|---|---|---|---|
| 1 | AI receptionist ("Lost Customer → Not Anymore") | 16.4 s | 9:16 | white / ice blue → deep navy + electric blue orb | Male VO, fast, ~2.7 words/s |
| 2 | DiyaLikha AI (education) | 35.9 s | 16:9 inside a 9:16 frame, title bar "My first SaaS demo video" | royal blue + white gradients, mascot | VO ~2.5 words/s |
| 3 | Higgsfield (AI video ads) | 29.5 s | 16:9 | lime #b5f000 + white + black glass UI | VO ~3 words/s |
| 4 | Jiwa+ (coffee app) | 25.9 s | 16:9 | coral red #ff5a5f + white, black type | VO ~3 words/s |

## 1. The core idea: the voiceover IS the edit

Every reference is built on one rule: **each spoken word or phrase gets its own animated beat on screen**.
There is almost no "footage". The screen is mostly typography plus a few product objects, and it changes every 0.4–1.5 s.

- Hard cuts are rare (ref 1: 2 cuts in 16 s; ref 3: 3 cuts in 30 s). Instead, the **same canvas keeps transforming**: text slides out as the next text arrives, shapes grow into the next background, the camera pushes into a UI element and that element becomes the next scene.
- New visual information arrives every **0.4–0.8 s** during fast lines and every **1.2–2 s** on "hero" moments (product UI, logo).
- The text on screen is the script, word for word, but compressed: the key nouns and verbs get big type and everything else is small or skipped.
- Pacing curve: fast problem hook (0–5 s) → one **pivot word** ("Not Anymore", "Without filming anything", "Jiwa+ solved it") → product-feature run (one feature ≈ 1.5–2.5 s) → brand / logo lock-up → call to action.

## 2. Technique catalogue (with timestamps)

### Kinetic typography (70 % of screen time)
1. **Word-by-word build** (ref 3 0.0–1.0, ref 1 6.0–8.5): words appear exactly on the voice, left to right, each with a 6–8 frame ease-out. The sentence re-centres itself as it grows.
2. **Two-tone emphasis**: the first word is ink (black/white), the key word is the brand colour ("Instant **Replies**", "Filming **Anything**", "Editors **Grab** the"). Used in every reference.
3. **Gradient sweep**: a new word enters in brand gradient (blue→cyan), then the colour wipes left→right to ink over ~0.5 s (ref 1 "Not Anymore" 7.9–8.5, ref 2 throughout).
4. **Scale slam**: one word fills the frame (ref 4 "craving", "tap / order / done"; ref 3 "Anything"), enters at 140–190 % with heavy blur and settles at 100 % in 6–8 frames (ease-out expo).
5. **Giant word fly-through** (ref 3 3.2–3.9): the word is so big it overflows the frame and slides sideways, then the camera pulls back to the normal sentence.
6. **Letter scramble reveal** (ref 1 "Lost Customer" 5.9–6.4): letters pop in a random order over ~0.5 s, each with blur → sharp.
7. **Word swap**: the old line lifts up and blurs out while the new line rises from below (ref 1 7.4–7.7, ref 2). There is never an empty frame.
8. **Constant slow zoom-out** on every held text (about 100 % → 92 % over 1–2 s), so even static text is alive.
9. **Motion blur on every move**: horizontal blur on sideways moves, radial/zoom blur on slams. This is the biggest single "premium" signal.
10. **Typed text + caret** in a prompt bar (ref 3 13.0–14.0) with a glowing "Generate" button that gets pressed.

### Backgrounds (never flat)
- Soft **colour blobs** drifting behind white (ref 3 lime blobs, ref 1 ice-blue, ref 2 blue clouds). Very low contrast, always moving.
- **Concentric ripple rings** expanding from the centre (ref 1 "Lost Customer", ref 2 orbit rings).
- **Full-bleed colour flashes**: alternating white ↔ brand colour on every slam word (ref 4: red / white / red / white, every 0.4–0.6 s).
- **Dark mode section** for the "tech/AI" part: navy-black with a glowing core (ref 1 orb 9.0–14.0, ref 3 black glass UI).
- Subtle film grain / noise on top.

### Transitions
- **Circle wipe**: a brand-colour circle grows out of a UI element (a button or icon) and becomes the next background (ref 4 11.7–12.5).
- **Shape morph**: a blob or line grows and becomes the logo (ref 3 5.0–6.0: black blob → squiggle → logo).
- **Push-in through an object**: the camera dives into a card or icon and comes out the other side (ref 2 orbit icon 11.5–12.0).
- **Zoom-blur / defocus cross-dissolve** (ref 1 5.3–5.6: the phone scene defocuses into white, and the next text resolves out of the blur).
- **Card shrink to logo**: the full-screen colour card shrinks with rounded corners into the app icon (ref 4 20.0–20.9).
- Every transition has a **whoosh**, and every slam has a **hit**.

### Product objects
- **3D phone mockup** with a perspective tilt: it starts lying flat in extreme close-up, the camera pulls back and the phone rises upright (ref 1 0.9–2.9). The title rides on the phone's top edge.
- **Floating UI cards** (notifications, chat bubbles, menus) flying in around the device at different depths: the near ones are bigger and blurrier, so the depth of field sells 3D (ref 1 2.9–5.0).
- **Glass UI panels**: dark translucent cards with a 1 px light rim and inner glow (ref 1 "Business" menu 13.8–14.8, ref 3 prompt bar).
- **Real product screens** shown big, angled, with a cursor clicking and a highlight following (ref 2 16–23, ref 3 10–11).
- **Mascot / app icon** as a recurring anchor (ref 2 buffalo, ref 4 app icon).
- A **cursor hand** clicks things, which makes the UI feel used rather than static.

### Camera
- There is always a camera move: a slow drift, a push-in on holds, or a fast pull-back on reveals.
- Easing is consistently **ease-out expo/quint** for entries (fast start, long soft landing) and **ease-in** for exits. Linear motion is never used except for the slow background drift.

### Sound
- VO is mixed loud and dry (ref 1 −13.6 LUFS overall).
- There is a **music bed** under the voice (heard in the gaps at roughly −27 to −45 dB), modern and upbeat, ~95–118 BPM.
- **SFX on every visual event**: whoosh (transitions), hit/boom (slams, logo), UI clicks/ticks (letters, cursor), shimmer (logo).

## 3. What we keep for Revluma

- Brand palette: blue `#2563eb` + cyan `#38bdf8` on white/ice for the "problem / human" part, then navy `#060915` with the **real Revluma orb** (`Frontend/assets/videos/rev-intell-orb-1080.mp4`) for the "Revluma / AI" part. This mirrors ref 1 almost exactly, and the orb is our own asset.
- Fonts: Schibsted Grotesk 800–900 for slams, Instrument Sans for small lines.
- Product footage: **only real Revluma screens** (standing rule). They go on angled device/glass panels, with cursor clicks and highlights; no invented UI.
- 9:16 native (refs 3 and 4 are 16:9; we stay vertical for TikTok/Reels/Shorts). Safe zones from `PLAN.md` still apply.
- Captions: the kinetic type *is* the caption, so no separate subtitle bar is needed (lines the type doesn't show can use a small caption line).
- Length: ~30–45 s per ad-style video. The references show this style is meant to be short and dense. For 60 s+ story episodes it works if the scenes keep switching every 1–2 s.
- Voice: voice-04, slightly faster delivery (the references run at ~2.7–3 words/s; our episodes ran ~2.2).

## 4. Pipeline (`motion/`)

The cinematic renderer (`cine.py`, Python/PIL) is great for anime stills with camera moves, but it cannot do 3D perspective, real motion blur, glass, or 60 layers of type cheaply. Motion design therefore uses a browser renderer:

- `motion/render.cjs`: headless Chromium renders an HTML scene **frame by frame at exact times** (`window.__seek(t)`), and the frames are piped into ffmpeg. The layout is 1080×1920, and `--scale 2` gives native 4K. `--stills t1,t2` writes review frames.
- `motion/lib.js`: easing curves (outExpo, inOutCubic, outBack…), `prog`/`vel` (progress and velocity for motion blur), seeded random for letter scrambles, `letters()` to split text, `mblur()` for directional SVG motion blur, and `set()` for transforms.
- Software rasterising (`--disable-gpu`) is ~10× faster than the bundled SwiftShader GL path: ~0.18 s per 1080p frame for a full scene, so 60 s at 1080p takes ~5–6 min.
- Sound effects reuse `cine.sfx()` (whoosh / hit / blip / key / riser), which are synthesised, so there are no licences to worry about.
- Setup after a sandbox reset: `cd /tmp/shot && npm i @sparticuz/chromium@131 puppeteer-core@23`, then decompress `node_modules/@sparticuz/chromium/bin/al2023.tar.br` into `/tmp/al2023`, and run with `LD_LIBRARY_PATH=/tmp/al2023/lib:/tmp`.

Style test: `out/motion_test/test.html` (6 s: word whip with motion blur → "left." colour slam → letter-scramble "Nobody told you" with ripple rings → "why." gradient sweep → circle wipe → orb + "Revluma" letter reveal + typed tagline).

## Re-fetching the Vosk model (word timings) after a sandbox reset
`tools/asr.py` expects `/tmp/asr/vosk-model-small-en-us-0.15` (alphacephei.com is not reachable from the sandbox; a GitHub mirror is):
```bash
mkdir -p /tmp/asr && cd /tmp/asr && R=Oceanejau/myJarvis P=Models/vosk-model-small-en-us-0.15
for f in $(gh api "repos/$R/git/trees/HEAD?recursive=1" --jq ".tree[]|select(.type==\"blob\")|select(.path|startswith(\"$P/\"))|.path" | grep -v Zone); do
  rel=${f#Models/}; mkdir -p $(dirname $rel); gh api -H "Accept: application/vnd.github.raw" "repos/$R/contents/$f" > $rel & done; wait
```

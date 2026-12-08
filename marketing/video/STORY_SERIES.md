# Story series: "Your Life As A …"

A recurring cartoon version of Splendor, told in the second person ("You…"),
one real chapter of his life per episode. The format is copied from a
reference TikTok we studied frame by frame ("Your Life As A Chad", 52 s).

## What the reference does (measured, not guessed)

| Element | Reference | Ours |
|---|---|---|
| Canvas | Black, 9:16 | Same |
| Title | Serif, white, fixed at the top for the whole video ("Your Life As A Chad") | Libre Caslon Text, 66 px, centre line at y 455 |
| Picture | One 3:2 illustration in a full-width band across the middle | Band y 562–1282 (1080 × 720) |
| Captions | One word at a time, same serif, white, under the picture, no animation | 86 px, centre line at y 1452 (above the 420 px bottom safe zone) |
| Motion | None. Every picture is a still. Only the opening tier chart slides in (~1 s) | Same, plus a slow 5 % push-in per shot so the frame never feels frozen |
| Cuts | 12 scenes in 52 s, a hard cut every ~4 s | 10 scenes, 30 shots in ~64 s, a cut every ~2.1 s (reaction swaps plus punch-ins) |
| Reaction swaps | Inside a scene, the same picture redrawn with a reaction, timed to the word ("everyone is **crying** laughing") | `Shot(at="word")` swaps on that word |
| Story | Hook tier chart (0–3 s) → many "You…" mini-scenes, each a complete joke → a thread planted early ("you wanted to get milk") → payoff at the end ("you forgot the milk") | Hook tier chart → real chapters → thread "you just want one store to sign up" → payoff "one store joins" |
| Ending | "Which tier is yours?" held ~3 s: loops back to the hook and drives comments | A question anyone can answer, held 2.4 s: "What's the most broke thing you've done for your dream?" |
| Audio | One narrator, short sentences, no music, silence between sentences | Voice-04, same |

Why it holds attention even though nothing moves: a new picture every few
seconds, every scene pays off on its own, the viewer is "you", the same
recognisable character in every scene, and an open thread that only closes at
the end.

## Rules for every episode (decided with Splendor)

- **Audience: everyone.** TikTok and Reels first, so no tech words (no "backend", "pull request", "deploy"). Say "server", "app", "customers".
- **Length: 60 s or more, but it must feel like 10 s.** How:
  - a cut every 2–2.5 s: reaction swaps plus punch-ins (`Shot(zoom=(cx, cy, z))`, the same picture zoomed onto a face or a screen on a key word);
  - a re-hook every 10–15 s, a short line that opens a new question ("Then it gets weird.", "And the server?");
  - a small payoff every few seconds, so leaving always means missing the next joke;
  - start in the middle of the crisis (first frame: the most dramatic picture, punched in on his face);
  - plant one thread in the first 5 s and pay it off in the last 5 s.
- **Say "Nigeria" early.** It is what makes the story his.
- **Voice:** voice-04 (AI), chosen by Splendor. **No music.**
- **"Part N"** under the title, so people follow for the next part.
- **End on a question about the viewer's life**, not about the video.

## The character (keep identical in every episode)

Master reference: `assets/character/splendor.png` (git-ignored), chosen by
Splendor: 2D anime style, cel shading, a slim young Nigerian man with light
brown skin, short curly black hair with faded sides, black rectangular glasses
and a black smartwatch. **Black hoodie (or t-shirt), grey joggers, black backpack.**
That outfit is the signature, like the red hoodie and plaid pants in the
reference. Recurring set: his small bedroom at night with a simple desk,
laptop, phone charging, a fan.

Style: **2D only, never 3D.** Pass `splendor.png` as the reference for every picture,
plus the scene's first picture for its reaction swaps.

Consistency rules for generating pictures:
1. Use `splendor.png` as the reference for every shot (plus the desk scene `01c_desk.png` for the room), with the same STYLE and CHARACTER text (in the episode file).
2. Most scenes happen in the same small bedroom: desk, lamp, plastic chair, standing fan, window.
3. 3:2 landscape, character fully inside the frame, no text in the image unless the scene needs a word (keep it to 1–2 words).
4. Reaction swaps: generate the second picture from the first one ("same picture, now he…"), so only the expression or one detail changes.

## Episodes ("My entire life")

Only real events. Anything marked **[Splendor]** needs his facts first.

| # | Title on screen | Chapter | Source |
|---|---|---|---|
| 1 | Your Life As A Founder (Part 1) | Server shut down over $7 → "all you wanted was one customer" → 200 stores one by one, the dust-plug button → 200 emails, 5 replies → "sold out on purpose… they weren't" → "both your fixes are wrong. She's right." → a night of free hosts that all want a card → the server sleeps 4–6:30, bill still $0 → one store signs up | `videos/s01_founder.py`, **done** (64 s) |
| P2 | I Built an AI That Investigates Why Customers Don't Buy | Why visitors leave: one checkout is a clue, many are a pattern; real Revluma screens in Scene 5 | `videos/s02_investigate.py`, **done** (87 s) |
| P3 | Nobody Tells You What Building a Startup Actually Feels Like | Splendor's own script: the highlights vs the 3 a.m. reality (debugging, failed experiments, unanswered emails, building something nobody knows exists yet) → showing up every day → "to every founder building from zero: keep going" → asks the audience for the hardest part | `videos/s03_reality.py`, **done** (78 s) |
| 2 | Your Life As A Leak Hunter | Five leaks on live stores: $34 card → different price and currency at the last step, price jumps ~40 % on click, "Cyber Monday, today only" on a Wednesday, set of five for $0.99 and every product weighing 0 g, the jewelry button that opens dust plugs | X day 3, LinkedIn day 3 |
| 3 | Your Life With $0 Servers | Suspended $7 short → a night of free hosts that all want a card → "what actually needs to be awake?" → Python sleeps until there's work, the backend naps 2.5 h a night → half the hours, bill still $0 | LinkedIn day 2, X day 2 |
| 4 | Your Life As A Cold Emailer | 200 personal emails with real fixes, 5 replies, 1 joins → the waitlist asked 11 required questions → now 2 | X day 2 |
| 5 | Your Life When A Merchant Replies | "Sold out on purpose" → you apologise → hours later "it wasn't" (the print provider couldn't ship to the US). "Both of your fixes were wrong": the brand name is how buyers find her, the code protects her margin. "A leak is only a leak if it isn't on purpose." | X day 1, X day 3 |
| 6 | Your Life As A Developer | The test that fails if anyone types a long dash (em dash), 500+ code changes merged, **[Splendor]** more dev moments | X day 1, repo |
| 7 | Your Life As A Shopify Store Owner | The merchant's side: the banner nobody took down, the button to the wrong page, the price that changes at checkout, sales that just… drop. Payoff: Revluma shows where they went | Leak posts |
| 8 | Your Life As A Developer In Nigeria | **[Splendor]** power, data, devices, the setup, coding at night | needs facts |
| 9 | Your Life Before Revluma | **[Splendor]** how he started coding, school, the first thing he built | needs facts |
| 10 | Your Life As A Founder's Family Member | **[Splendor]** "so what do you actually do?" | needs facts |

## Production steps

1. Script: write the episode file in `videos/` (scenes, trigger words, punch-ins, image prompts). ~135–150 words gives 60–70 s with voice-04.
2. Voice: one clip per scene with voice-04, saved to `assets/<id>/vo_NN.wav` (git-ignored).
3. Animatic: `python3 story.py videos/<file>.py` renders with placeholder cards where art is missing. Check the timing.
4. Art: `--prompts` writes `out/<id>/prompts.md`. Generate each shot as `assets/<id>/img/<name>.png`.
5. Render again: same command. `--sheet` makes a one-frame-per-second contact sheet for review.

## Part 2 onward: cinematic renderer (`cine.py`)

Part 3 (`videos/s03_reality.py`) uses the same renderer with only anime frames, no product footage. Its 10 frames were all generated from `splendor.png`. A source backup (frames + voice + word timings) is in the Drive video folder as "Part 3 - source art + voice (backup).zip".

Episode 2, "I Built an AI That Investigates Why Customers Don't Buy" (`videos/s02_investigate.py`),
uses a full-frame anime-documentary format instead of the Part 1 band layout. It has:
- a moving camera with punch-ins;
- transitions: flash, whip, glitch, fade, black;
- animated titles synced to voice words, HUD tags, journey timeline and pulse rings;
- short captions with a soft band behind them;
- generated sound effects (no music, by Splendor's call), loudness normalised to -14 LUFS.

Rules:
- Product footage must be **real**. Screenshots go in `assets/s02/screens/<name>.png`:
  `command_center`, `store_performance`, `evidence`, `rev_intelligence`, `next_steps`.
  A missing one renders as a yellow "REAL SCREENSHOT NEEDED" card, never as invented UI.
- Patterns are shown as *possible*, never as proven causes.

Toolchain (all offline, nothing is persisted outside the repo):
- **4K art:** `upscale.py` (Real-ESRGAN anime 4x, numpy) turns `img/*.png` into `img4k/` at about 30 s per picture.
  The model fetch command is in its docstring.
- **Word timing:** the Vosk small English model, stored as plain files (not LFS) in `wu-jeffery/BetterVue`:
  1. List the files with `gh api "repos/wu-jeffery/BetterVue/git/trees/main?recursive=1"`.
  2. Download every file under `server/models/vosk-model-small-en-us-0.15/` with
     `gh api -H "Accept: application/vnd.github.raw" repos/wu-jeffery/BetterVue/contents/<path>`.
  3. Save them to `/tmp/asr/vosk`, then run `pip install vosk`.
  4. Write `assets/<ID>/words_asr.json` as `{wav: [[word, start, end], ...]}`.
  The episode file holds the corrected words; the recogniser only supplies the timing.
- **Render:**
  - `cine.py <ep> --sheet` gives a contact sheet; `--preview t...` gives single frames.
  - `--res 1080` makes a draft (about 6 min).
  - `--res 2160` makes the 4K master plus a 1080p copy.

### Part 2 product screens (real Revluma screenshots)
Final version: screenshots Splendor took of the live dashboard (test store, light theme, 1920 px wide).
Each crop is upscaled 4x with `upscale.py` (Real-ESRGAN), scaled back to 3072 px wide (2048 for the
narrow one) and padded 1.2% in its corner colour. Crops are in the original screenshot pixels:
- `command_center`: Command Center overview, box (372, 144, 1892, 749): greeting, KPI cards, Today's Priorities, severity donut.
- `store_performance`: Rev Intell home, box (371, 98, 1887, 840): "What do you want to know about revluma-test-store-v1?".
- `evidence`: Rev Intelligence sample investigation (site demo, marked "Sample store"), box (184, 10, 1697, 788).
- `rev_intelligence`: Today's Priorities findings list, box (404, 103, 1378, 877).
- `next_steps`: Today's Brief / Operational Brief, box (372, 98, 1892, 872), ends on Recommended Priority #1.
The sidebar (with the account name and email) is cropped out on purpose.
The earlier DEV-preview captures (`tools/dashboard_shots.cjs`) are kept in `assets/s02/screens_preview_v1/`.

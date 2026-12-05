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
| Cuts | 12 scenes in 52 s, a hard cut every ~4 s | 10 scenes, 21 shots in ~59 s, a cut every ~2.8 s |
| Reaction swaps | Inside a scene, the same picture redrawn with a reaction, timed to the word ("everyone is **crying** laughing") | `Shot(at="word")` swaps on that word |
| Story | Hook tier chart (0–3 s) → many "You…" mini-scenes, each a complete joke → a thread planted early ("you wanted to get milk") → payoff at the end ("you forgot the milk") | Hook tier chart → real chapters → thread "you just want one store to sign up" → payoff "one store joins" |
| Ending | "Which tier is yours?" held ~3 s: loops back to the hook and drives comments | "Which tier are you?" held 2.4 s |
| Audio | One narrator, short sentences, no music, silence between sentences | Voice-04, same |

Why it holds attention even though nothing moves: a new picture every few
seconds, every scene pays off on its own, the viewer is "you", the same
recognisable character in every scene, and an open thread that only closes at
the end.

## The character (keep identical in every episode)

Splendor, a young Nigerian man in his early twenties, light skin, face from his
real photo. **Black t-shirt or black hoodie, grey joggers, black backpack.**
That outfit is the signature, like the red hoodie and plaid pants in the
reference. Recurring set: his small bedroom at night with a simple desk,
laptop, phone charging, a fan.

Style options (pick one after seeing the test portraits, then never change it):
- **2D**: clean webtoon / anime-inspired cartoon, soft cel shading, warm palette (the reference look).
- **3D**: animated feature-film look, soft lighting.

Consistency rules for generating pictures:
1. Make a character sheet first (front, three-quarter, full body) from his photo, in the chosen style.
2. Every shot is generated with the photo **and** the character sheet as references, with the same STYLE and CHARACTER text (in the episode file).
3. 3:2 landscape, character fully inside the frame, no text in the image unless the scene needs a word (keep it to 1–2 words).
4. Reaction swaps: generate the second picture from the first one ("same picture, now he…"), so only the expression or one detail changes.

## Episodes ("My entire life")

Only real events. Anything marked **[Splendor]** needs his facts first.

| # | Title on screen | Chapter | Source |
|---|---|---|---|
| 1 | Your Life As A Founder | The first month: 500 PRs, 200 stores by hand, 200 emails → 5 replies → 1 joins, "sold out on purpose", "both fixes wrong", suspended $7 short, the night hunting for a free host, the server that sleeps 04:00–06:30 Lagos time, the em-dash test | `videos/s01_founder.py` (script done, voice done) |
| 2 | Your Life As A Leak Hunter | Five leaks on live stores: $34 card → different price and currency at the last step, price jumps ~40 % on click, "Cyber Monday, today only" on a Wednesday, set of five for $0.99 and every product weighing 0 g, the jewelry button that opens dust plugs | X day 3, LinkedIn day 3 |
| 3 | Your Life With $0 Servers | Suspended $7 short → a night of free hosts that all want a card → "what actually needs to be awake?" → Python sleeps until there's work, the backend naps 2.5 h a night → half the hours, bill still $0 | LinkedIn day 2, X day 2 |
| 4 | Your Life As A Cold Emailer | 200 personal emails with real fixes, 5 replies, 1 joins → the waitlist asked 11 required questions → now 2 | X day 2 |
| 5 | Your Life When A Merchant Replies | "Sold out on purpose" → you apologise → hours later "it wasn't" (the print provider couldn't ship to the US). "Both of your fixes were wrong": the brand name is how buyers find her, the code protects her margin. "A leak is only a leak if it isn't on purpose." | X day 1, X day 3 |
| 6 | Your Life As A Developer | The em-dash unit test, 500+ merged PRs, **[Splendor]** more dev moments | X day 1, repo |
| 7 | Your Life As A Shopify Store Owner | The merchant's side: the banner nobody took down, the button to the wrong page, the price that changes at checkout, sales that just… drop. Payoff: Revluma shows where they went | Leak posts |
| 8 | Your Life As A Developer In Nigeria | **[Splendor]** power, data, devices, the setup, coding at night | needs facts |
| 9 | Your Life Before Revluma | **[Splendor]** how he started coding, school, the first thing he built | needs facts |
| 10 | Your Life As A Founder's Family Member | **[Splendor]** "so what do you actually do?" | needs facts |

## Production steps

1. Script: write the episode file in `videos/` (scenes, trigger words, image prompts). Keep it under ~130 words for under 60 s.
2. Voice: one clip per scene with voice-04, saved to `assets/<id>/vo_NN.wav` (git-ignored).
3. Animatic: `python3 story.py videos/<file>.py` renders with placeholder cards where art is missing. Check the timing.
4. Art: `--prompts` writes `out/<id>/prompts.md`. Generate each shot as `assets/<id>/img/<name>.png`.
5. Render again: same command. `--sheet` makes a one-frame-per-second contact sheet for review.

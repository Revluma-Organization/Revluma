# Short-form video plan: Splendor + Revluma

Platforms: TikTok, Instagram Reels, YouTube Shorts, X and LinkedIn.

All five take the same master file, so each video is made once:

| Setting | Value |
|---|---|
| Format | 1080 × 1920 (9:16), 30 fps, H.264 MP4, AAC audio |
| Length | 30–60 s. Under 60 s keeps it a Short on YouTube and avoids LinkedIn's long-video drop-off. |
| Captions | Burned in, word by word, inside the safe zone. Most viewers watch muted, and each app covers the edges with its own buttons. |
| Safe zone | Keep text and faces out of the top 250 px and the bottom 420 px, and leave 120 px clear on the right (TikTok and Reels buttons). |
| First 2 seconds | The hook is on screen as text and spoken at the same moment. No logo intro. |
| End | The last 2 s loop back to the first line, so replays read naturally. A "revluma.com" end card on LinkedIn, X and YouTube only; TikTok and Reels lose reach with a hard call to action. |

House look (same as the X and LinkedIn renderers): white or black cards, black ink, one blue (#2563eb), Schibsted Grotesk headlines, Instrument Sans body, and the Revluma bird.

Every story and number below comes from posts already written in `marketing/x` and `marketing/linkedin`. Nothing is invented. Anything marked **[Splendor]** needs a fact only Splendor can give.

## The series

| # | Working title | Hook (first 2 s) | Source |
|---|---|---|---|
| 1 | Who I am | "I'm building a company from Nigeria with a server budget of zero dollars." | X day 1 intro, LinkedIn day 2 |
| 2 | $7 short | "Three months ago my backend got suspended. I was seven dollars short." | LinkedIn day 2 |
| 3 | 200 emails | "I sent 200 cold emails. Five people replied. One signed up." | LinkedIn day 2, X day 2 |
| 4 | Leak: the price changes at the last step | "This store said $34. At checkout it said $49." | LinkedIn day 3, leak 1 |
| 5 | Leak: the sale ended, the banner didn't | "It's Wednesday. This store still says Cyber Monday, today only." | Leak 3 |
| 6 | Leak: five for the price of one | "Set of five. Ninety-nine cents." | Leak 4 |
| 7 | "Sold out" on purpose? | "A store owner told me his products were sold out on purpose. They weren't." | X day 1 |
| 8 | A merchant told me I was wrong | "A store owner replied to my email. Both of my fixes were wrong." | X day 3 |
| 9 | A unit test for punctuation | "Our codebase fails if anyone types an em dash." | X day 1 |
| 10 | What Revluma sees inside a store | "From outside, I can see a broken price. From inside, I can see how many people left because of it." | X day 3, plus the Phase 5 checkout insight |

Videos 4–6 are one series ("Leaks I found on live stores, part 1/2/3"). A series gives people a reason to follow.

## Video 1: "Who I am" (about 45 s)

Voice: first person, Splendor.

| Time | Voiceover | On screen |
|---|---|---|
| 0–3 s | I'm building a company from Nigeria with a server budget of zero dollars. | **[visual from Splendor]**, with the caption "$0 server budget" punched in, the 0 in blue. |
| 3–9 s | I'm Splendor. I build Revluma: it finds the places where Shopify stores lose sales they'd already earned. | Name card: "Splendor Benjamin, founder and developer". The Revluma bird. |
| 9–17 s | I've checked more than two hundred Shopify stores by hand. A price that jumps at checkout. A sale banner still up after the sale ended. A button that goes to the wrong page. | Fast cuts: three leak cards, one per beat (motion graphics, no store names). |
| 17–27 s | None of that shows up in normal analytics. The store owner just sees fewer sales, and never finds out why. | A sales line that dips, with a question mark. |
| 27–38 s | So Revluma reads the store itself: checkouts, orders, refunds, stock, and now every checkout step, and points at the leak and the evidence behind it. | Dashboard screens (demo data): a finding card, then the checkout-step view. |
| 38–45 s | I'm building it in public, the numbers, the wins, the mistakes. Follow along. | **[Splendor]** face or desk shot. The caption "Day [N] of building in public". |

About 110 words, which fits 45 s at a relaxed pace.

## Production

1. Splendor sends the visuals he wants to use (photos, screen recordings, clips). Put them in `marketing/video/assets/`, which is git-ignored.
2. The voiceover: either an AI voice picked from two samples, or Splendor records it on a phone (quiet room, phone 20 cm away, WAV or voice memo).
3. Rendering is scripted, so captions are timed to the voice and every video uses the same look. Output goes to `marketing/video/out/<video>/`, which is git-ignored.
4. Each render produces one master MP4 plus a posting sheet with a caption per platform, 0–3 hashtags, and the link in the first comment for LinkedIn and X.

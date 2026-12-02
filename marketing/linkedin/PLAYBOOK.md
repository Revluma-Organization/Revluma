# LinkedIn playbook: Revluma page + Splendor's profile

Goal: 1,000+ views on every post. Nobody can promise that number, but these
are the things that make it likely. Researched 2 December 2026.

## Where we start (2 Dec 2026)

| Account | Followers | Last post |
| --- | --- | --- |
| Splendor Benjamin (personal) | ~56 followers, 42 connections | 3 Sep 2026 (three months quiet) |
| Revluma (company page) | 2 followers | none found |

With an audience this small, the first views of a post don't come from
followers. They come from people Splendor has just commented with or connected
to, and from 2nd degree connections who see the post when someone they know
comments on it. So the daily routine below matters more than any single post.

## How LinkedIn decides reach (2026)

- **The first 60 to 90 minutes decide it.** LinkedIn shows a new post to a small
  group first. If people stop to read it and comment, it gets shown to more people.
  About 5 real comments in the first hour is enough to push a post to 2nd degree
  connections.
- **What counts most:** time spent on the post (dwell time), saves, sends in DMs,
  comments (worth several times a like), then reactions. Long, thoughtful comments
  count for more than short ones. Replies from the author count too.
- **It matches posts to topics, not just to your network.** Most of the feed now
  comes from topic match. Stick to 2 or 3 topics so LinkedIn learns who to show us to:
  1. Building Revluma in public from Nigeria (real numbers, real mistakes)
  2. Where Shopify stores leak revenue, and how to fix it
  3. (Sometimes) Lessons for early founders on $0 budgets
- **Formats, best first:** PDF document carousel (8 to 12 slides, portrait
  1080x1350) > native video 30 to 90 s > one image + text > text only.
- **Links in the post cut reach** (estimates range from 18% to 60%). The link goes in the first comment.
- **Hashtags:** 0 to 3 specific ones. More than that looks like spam.
- **Penalties:** engagement pods (groups that like and comment on each other's posts) get
  detected. So do copied comments and generic AI-sounding posts.
- **Company pages reach about 2% of their followers.** Personal profiles get
  several times more engagement, and posts reshared by employees reach a lot more people.
  **Splendor's profile does most of the work; the page is where people go to check us out.**
- **How often:** personal 3 to 5 posts a week, the page 2 to 4. One post per
  account per day at most. A post keeps getting shown for 1 to 3 days, and a
  second post that day competes with it.

## Writing a post

1. **Hook first.** The app shows about 140 characters or 3 lines before "...more"
   (a blank line uses up one of the 3). Line 1 is a surprising fact or tension; line 3
   makes people want to tap "more".
   Example: "Three months ago my backend got suspended. I was $7 short." / "This week I cut our server hours in half. The bill is still $0."
2. **1,200 to 1,800 characters.** Short paragraphs, one idea each. Numbered steps.
3. **A story with real numbers:** problem, the wrong first try, the fix, the result, the lesson.
4. **End with one specific question** that is easy to answer from experience.
5. **Media on every post.** Carousel for the main story, one image card otherwise.
6. **Link in the first comment**, with a `?src=linkedin` (Splendor) or `?src=linkedin-co` (page) tag.
7. **Never name merchants. No em dashes. No host names. Every claim must have happened.**
8. Check how it looks before posting at linkedinpreview.com (free, no sign up,
   open source): paste the text, look at the mobile view, check the hook stops at the right place.

`render.py` checks rules 1, 2, 4, 5, 6 and 7 (dashes) automatically and fails if a post breaks them.

## Daily routine

**Splendor (30 minutes, every weekday)**
- 20 to 30 connection requests with a short note to Shopify store owners,
  ecommerce operators and founders in Nigeria. LinkedIn limits invitations per week
  (roughly 100 to 200), so stay inside that.
- 10 to 15 comments on other people's posts in our topics: 2 or 3 sentences that
  add something. Early comments on bigger accounts are seen by their audience.
- 5 of those comments in the 30 minutes before you post.
- Reply to every comment on your own post, within the first hour where possible.

**The 5 teammates (10 minutes when a post goes up)**
- Revluma listed as current position on their profile; follow the page.
- Read the whole post or carousel, then comment with something real, in their own words.
- Repost one post a day with 2 or 3 lines of their own thoughts.
- No "Great post!", no copied comments, no outside engagement groups.

**The page**
- Posts useful, saveable things for merchants (checklists, store checks).
- Reposts Splendor's main story with its own 2 or 3 lines ("Repost with your thoughts").
- Splendor invites new connections to follow the page each week (Page admin, "Invite to follow").

## One-time profile fixes

- Splendor's headline still says "Software Engineer at Fiverr" and his About
  still mentions @RevlumaAI and churn prediction. Lead with Revluma and what it does
  for Shopify merchants. Use @Revluma.
- Add the best carousel and the waitlist link to Featured.
- The page About: add one plain line for merchants about what Revluma does.

## Files

- `render.py`: draws the cards and carousels (1080x1350, house look from
  `marketing/x/render.py`), checks every post, writes the posting sheet.
- `days/dayNN.py`: posts for a day. Run
  `python3 marketing/linkedin/render.py marketing/linkedin/days/day02.py`.
  Needs `pip install pillow fonttools brotli` and `npm ci` in `Frontend/Landing` (fonts).
- `out/dayNN/` (git-ignored): PDFs, PNGs and `posting-sheet.md`.

## Measuring

After 48 hours, write down views, reactions, comments, reposts and new followers for each
post, and how many waitlist joins came with `src=linkedin` / `src=linkedin-co`.
Keep the formats and topics that beat the median; drop the rest.

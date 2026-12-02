# LinkedIn, Day 2: Thursday 3 December 2026 (plus Friday 4 December). Times are WAT (UTC+1).
# Same story as marketing/x/days/day02.py, rewritten for LinkedIn: one long
# post per account per day, a hook that works before "...more", a carousel or
# image on every post, the link in the first comment, a question at the end.
# Rules: every claim is something that happened; no merchant or store names;
# no em dashes; no host names. Facts (checked 2 Dec): free plan = 750 instance
# hours a month; 2 services x 744 h = 1,488 h; Python on demand (~1 min cold
# start); backend naps 04:00 to 06:30 Lagos in December; ~half the hours; bill
# $0. Outreach on 1 Dec: ~200 emails, 5 replies, 1 signup; one reply asked about
# VAT on payouts. Old waitlist form: 11 required answers; quick join: 2 fields.
# Splendor's LinkedIn post of 28 Aug 2026: "My backend just got suspended $7 short".

TITLE = "LinkedIn posting sheet: Day 2, Thursday 3 and Friday 4 December 2026"

INTRO = """
Why only one post per account per day: on LinkedIn a post keeps getting shown
for 1 to 3 days, and a second post on the same day competes with the first.
X gets five a day. LinkedIn gets one good one. The Friday posts below carry the
second half of the Day 2 story.

How to post a carousel: in the LinkedIn app or on desktop, start a post, tap
"+" (or "More"), choose "Add a document", upload the PDF and type the document
title shown. Do NOT upload the slides as separate images.

The first 60 minutes decide how far a post goes:
1. Publish at the time shown, then post the "First comment" yourself straight away.
2. Stay on LinkedIn for the next hour. Reply to every comment with a real
   answer or a follow-up question (a reply of 10+ words, not "Thanks!").
3. Message the 5 teammates the link (one message in the team group, not
   individual requests). They should read the whole post or carousel and leave a comment
   that adds something: a question, their own experience, a disagreement.
   Never "Great post!" and never a copied line. Same wording from many people
   looks like an engagement pod, and LinkedIn cuts the reach of those posts.
4. In the 30 minutes before you post, leave 5 thoughtful comments on other
   people's posts (Shopify, ecommerce, founders in Nigeria). LinkedIn shows your
   new post to the people you just talked to.

Every link uses a tag so the waitlist shows where people came from:
?src=linkedin (Splendor) and ?src=linkedin-co (company page).

The Friday posts mention the 2 field quick join. Post them only once the new
waitlist is live (after the Render redeploy). If it is not live yet, see the
note under each one.
"""

FIRST_COMMENT_FOUNDER = (
    "For anyone running a Shopify store: we're opening Founding Merchant spots. "
    "Founding merchants use Revluma early and talk with us about what to build next.\n\n"
    "https://getrevluma.com/waitlist?src=linkedin"
)

POSTS = [
    # ================================================================ Splendor, Thursday
    {
        "account": "founder", "slug": "zero-dollar-servers", "time": "Thu 08:30",
        "kind": "Story + carousel (the big one of the week)",
        "length": (1300, 2200),
        "text": """Three months ago my backend got suspended. I was $7 short.

This week I cut our server hours in half. The bill is still $0.

Quick context. Revluma runs on two servers: a Node backend that serves our site and waitlist, and a Python service that does the heavy analysis of Shopify store data.

We're pre-revenue, and I'm building from Nigeria with almost no buffer. So the server budget is $0.

The free plan gives 750 server hours a month.
Two servers running all month need 1,488.

That doesn't fit. My first move was to look for a new free host. I spent a whole night on it. Every option wanted a card, had closed its free tier, or needed a paid plan for what we run.

The real fix started with a question I should have asked first:
What actually needs to be awake?

1. The backend stays on. Visitors touch it directly, so it can't sleep.

2. The Python service sleeps until there's real work. When someone needs an analysis, it wakes up in about a minute.

3. Background jobs can't wake it. A scheduled job that needs Python skips its turn while it sleeps. The work waits in the database and runs the next time it's awake.

4. The backend takes a short nap. 2.5 hours a night, 04:00 to 06:30 Lagos time, when almost nobody visits. If someone does, the page tells them it's waking up instead of looking broken.

Result: about half the server hours. Bill still $0. Nothing switched off.

The lesson is bigger than servers. Before you pay for more of anything, check how much of it is actually being used.

The full breakdown is in the slides.

Founders building on free tiers: what's the one thing you refuse to pay for until you have revenue?

#buildinpublic #startups""",
        "first_comment": FIRST_COMMENT_FOUNDER,
        "media": {"type": "carousel", "doc_title": "How we run two servers for $0", "slides": [
            {"kind": "cover", "eyebrow": "Building in public", "title": "Two servers. $0 a month. Still running.",
             "highlight": "Still running.", "sub": "How I cut our server hours in half without switching anything off.",
             "cue": "Swipe"},
            {"kind": "stats", "eyebrow": "The problem", "title": "The maths didn't fit.",
             "stats": [("750", "free server hours a month"), ("1,488", "hours to run two servers all month"),
                       ("$0", "our server budget, pre-revenue"), ("$7", "how short I was when the backend got suspended")]},
            {"kind": "point", "num": "?", "title": "My first move was the wrong one.",
             "body": "I spent a night looking for a new free host. Every option wanted a card, had closed its free tier, or needed a paid plan.",
             "fix": "Ask a better question first: what actually needs to be awake?"},
            {"kind": "point", "num": "01", "title": "The backend stays on.",
             "body": "It serves the site and the waitlist. People touch it directly, so it can't make them wait.",
             "fix": "Keep always on only the parts users touch directly."},
            {"kind": "point", "num": "02", "title": "Python sleeps until there's real work.",
             "body": "It runs the heavy analysis. Most hours of the day, there's none to run.",
             "fix": "It wakes in about a minute when someone needs an analysis."},
            {"kind": "point", "num": "03", "title": "Background jobs can't wake it.",
             "body": "A scheduled job that needs Python skips its turn while Python sleeps.",
             "fix": "Nothing is lost. The work waits in the database for the next run."},
            {"kind": "point", "num": "04", "title": "The backend takes a short nap.",
             "body": "2.5 hours a night, 04:00 to 06:30 Lagos time, when almost nobody visits.",
             "fix": "If someone does visit, the page says it's waking up instead of looking broken."},
            {"kind": "stats", "eyebrow": "The result", "title": "Half the hours. Same product.",
             "stats": [("~50%", "fewer server hours"), ("$0", "monthly server bill"),
                       ("0", "features switched off"), ("~1 min", "for Python to wake up")]},
            {"kind": "list", "eyebrow": "Steal this", "title": "Before you pay for more:", "dark": True,
             "items": ["List everything that runs all day", "Mark what users touch directly",
                       "Let the rest sleep until there's real work", "When something wakes, tell people why they're waiting"]},
            {"kind": "cover", "eyebrow": "Your turn", "title": "What won't you pay for before revenue?",
             "highlight": "before revenue?", "sub": "Tell me in the comments. I read every one.", "dark": True},
        ]},
        "note": "Best post of the week: give it the full first hour. If it does well, add it to Featured on your profile.",
    },

    # ================================================================ Revluma page, Thursday
    {
        "account": "brand", "slug": "three-store-checks", "time": "Thu 12:30",
        "kind": "Useful carousel for merchants (built to be saved)",
        "length": (1000, 2000),
        "text": """3 checks we'd run on any Shopify store before its biggest week of the year. All 3 take about 10 minutes.

We've been looking closely at Shopify stores for our Founding Merchants program. A few of the same things keep coming up, and none of them needs an app to find.

1. Is anything selling for $0.00 by mistake?
Open your store and add this to the end of its address:
/collections/all?sort_by=price-ascending
The cheapest products show first. A $0.00 item at the top that shouldn't be free is a sale you're giving away.

2. Which product images have no alt text?
In Shopify admin, go to Products and click Export. Open the CSV and find the Image Alt Text column. Every blank cell is a photo that Google and screen readers can't describe.

3. Does checkout work the way your customers use it?
Buy something from your own store. On your phone, on mobile data, with a discount code and a real card. Then refund it. Anything that annoyed you is annoying your customers too.

The full steps are in the slides. Save this for the next time you have 10 spare minutes.

Which check would you add to this list?

#shopify #ecommerce""",
        "first_comment": (
            "We're building Revluma to run checks like these on your Shopify store every week and tell you "
            "which ones are costing you money. Founding merchants get it first:\n\n"
            "https://getrevluma.com/waitlist?src=linkedin-co"
        ),
        "media": {"type": "carousel", "doc_title": "3 Shopify store checks in 10 minutes", "slides": [
            {"kind": "cover", "eyebrow": "Before your biggest week", "title": "3 store checks.\n10 minutes.\nNo apps.",
             "highlight": "No apps.", "sub": "Things we keep finding when we look closely at Shopify stores.", "cue": "Swipe"},
            {"kind": "list", "eyebrow": "Check 1 · 1 minute", "title": "Is anything free by mistake?",
             "items": ["Open your store in a browser", "Add /collections/all?sort_by=price-ascending to the address",
                       "The cheapest products show first", "Anything at $0.00 that shouldn't be? Fix the price"]},
            {"kind": "list", "eyebrow": "Check 2 · 2 minutes", "title": "Which images have no alt text?",
             "items": ["Shopify admin: Products, then Export", "Open the CSV in any spreadsheet",
                       "Find the Image Alt Text column", "Every blank cell is an image nobody described"]},
            {"kind": "list", "eyebrow": "Check 3 · 7 minutes", "title": "Buy from your own store.",
             "items": ["Use your phone, on mobile data", "Apply a discount code at checkout",
                       "Pay with a real card", "Refund it, and fix anything that annoyed you"]},
            {"kind": "cover", "eyebrow": "Your turn", "title": "Which check would you add?", "highlight": "you add?",
             "sub": "Tell us in the comments. We'll turn the best ones into the next list.", "dark": True},
        ]},
        "extras": [
            {"label": "Thu 16:00 · Revluma page reposts Splendor's 08:30 post (use \"Repost with your thoughts\", not a plain repost)",
             "text": "How our founder kept both of our servers running on $0 while we're pre-revenue.\n\nThe idea we're keeping: before paying for more, check what actually needs to be running. Worth a read if you're building on a free tier."},
        ],
        "note": "The path in check 1 has no domain on purpose, so LinkedIn doesn't treat the post as a link post.",
    },

    # ================================================================ Splendor, Friday
    {
        "account": "founder", "slug": "two-hundred-emails", "time": "Fri 08:30",
        "kind": "Lesson + image (post once quick join is live)",
        "length": (1300, 2200),
        "text": """I sent about 200 cold emails to Shopify merchants. Each one had a real fix for their store.

5 people replied. 1 joined our waitlist.

These weren't templates with a name swapped in. I looked at every store and wrote down one specific thing worth fixing, like product images with no alt text or a missing policy page. The invite to our waitlist came last.

The replies were worth it. One merchant asked a detailed question about VAT on their payouts, and it turned into a feature idea we hadn't considered.

But 5 replies and 1 signup is a leaky funnel. So I looked at what happened after someone clicked.

Our waitlist asked 11 required questions before you got a place.

I built that form to learn about each store. In practice it asked a busy store owner, who had never heard of us, to do homework as a favour to a stranger.

So we changed it. Joining now takes 2 fields: your email and your store. The full application still exists. It's optional, and your place in the queue is the same either way.

Asking for less up front is the oldest advice in the book. I still had to learn it with my own numbers.

What I'm taking from this:

1. Value first gets real conversations. 5 from 200 is low, but every one of those 5 was real.
2. Every extra question is a reason to leave.
3. Measure it. Every link we share now says which channel it came from, so next time I'll know what actually brings people in.

I'll share the numbers from the next batch when they're in.

If you've done cold outreach to small business owners: what reply rate did you get, and what changed it?

#buildinpublic #startups""",
        "first_comment": FIRST_COMMENT_FOUNDER.replace("Founding merchants use Revluma early", "Joining takes 2 fields. Founding merchants use Revluma early"),
        "media": {"type": "image", "card": {
            "kind": "stats", "eyebrow": "Building in public · Lesson", "title": "From 11 questions to 2.",
            "stats": [("~200", "personal emails to merchants"), ("5", "replies"),
                      ("1", "waitlist signup"), ("2", "fields to join now")],
            "sub": "Asking for less up front is old advice. I still had to learn it with my own numbers."}},
        "note": "If the quick join is not live yet, post this on Monday instead and post nothing on Friday. Never name the merchant who asked about VAT.",
    },

    # ================================================================ Revluma page, Friday
    {
        "account": "brand", "slug": "quick-join", "time": "Fri 12:30",
        "kind": "Shipped (post once quick join is live)",
        "length": (700, 1600),
        "text": """Joining Revluma's Founding Merchants waitlist now takes 2 fields. It used to take 11 questions.

Your work email and your Shopify store URL. That's it, and your place is saved.

Why we changed it: the old form asked busy store owners to answer 11 required questions before they had seen anything from us. Too much, too early. Our founder wrote about the numbers behind that decision this morning.

Want to tell us more about your store? The full application is still there. It's optional now, and your place in the queue stays the same.

Founding merchants use Revluma early and talk with our team about what to build next. We review every store ourselves.

Link in the first comment.

Shopify merchants: how many questions would you answer to join a waitlist before you'd close the tab?

#shopify""",
        "first_comment": "Join in 2 fields:\n\nhttps://getrevluma.com/waitlist?src=linkedin-co",
        "media": {"type": "image", "card": {
            "kind": "cover", "eyebrow": "Shipped", "title": "Join the waitlist in 2 fields.", "highlight": "2 fields.",
            "sub": "Work email and store URL. The full application is optional, and your place stays the same."}},
        "extras": [
            {"label": "Fri 15:00 · Revluma page reposts Splendor's 08:30 post with thoughts",
             "text": "The numbers behind why our waitlist now takes 2 fields instead of 11 questions. Honest numbers from our first outreach."},
        ],
        "note": "If the quick join is not live yet, skip this one and post it on the day it is.",
    },
]

APPENDIX = [
    {"title": "Every day: the founder's 30 minutes (this is what gets the views)", "body": """
With about 56 followers, the post alone won't reach 1,000 people. Most first views
come from people you've just talked to and from 2nd degree connections reached
through comments. So:

- 20 to 30 connection requests a day, with a one line note, to Shopify store
  owners, ecommerce operators, and founders in Nigeria. Example note:
  "I'm building Revluma for Shopify merchants and share what I learn in public. Would love to connect."
  More connections = a bigger first audience for every post.
- 10 to 15 real comments a day on other people's posts in the same topics.
  2 or 3 sentences that add something. Comment on bigger accounts early (in their first hour).
- Reply to every comment on your own posts, in the first hour if you can.
"""},
    {"title": "Every day: each teammate's 10 minutes", "body": """
- Add Revluma as your current position on your LinkedIn profile (it links your
  network to the page and every post the page makes).
- Follow the Revluma page and turn on the bell for Splendor's profile.
- When a post goes up, read all of it, then comment with something real
  (a question, your own experience, a disagreement). Different words from everyone.
- Repost with your own thoughts (2 or 3 lines in your own words) one of the
  two posts each day. Not both, not with the same text.
- Never ask outside people to like or comment, and don't join engagement groups.
"""},
    {"title": "One time: profile fixes before Thursday 08:30", "body": """
- Headline. It still says "Software Engineer at Fiverr". Lead with Revluma, e.g.
  "Founder, Revluma | Helping Shopify stores find where revenue leaks | Building in public from Nigeria".
- About. It still mentions @RevlumaAI and churn prediction. Update to the current product
  and handle (@Revluma). First line should say who it's for.
- Featured. Add the Thursday carousel and the waitlist link.
- Company page: invite your connections to follow (Page admin view, "Invite to follow").
  Do it again every time you add new connections.
- Company page About: it says "AI-powered operational intelligence". Keep it, but add
  one plain line for merchants, e.g. "Revluma watches your Shopify store and tells you where revenue is leaking and what to fix first."
"""},
]

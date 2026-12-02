# Day 2: Thursday 3 December 2026. Times are WAT (UTC+1).
# Story of the day: we cut our server hours in half, kept the bill at $0, and
# kept everything running. Second story: the waitlist went from 11 required
# answers to 2.
# Rules: every claim is something that happened; no merchant or store names;
# links go in the first reply; no em dashes; every post has an image.
# Facts used (checked 2 Dec): Render free = 750 instance hours a month per
# workspace; 2 services x 744 h (31 days) = 1,488 h; Python now on demand
# (~1 min cold start), backend naps 150 min nightly in December (04:00 - 06:30
# Lagos); ~half the hours. Outreach: ~200 emails, 5 replies, 1 signup. The old
# form had 11 required answers; quick join has 2 fields.

TITLE = "X posting sheet: Day 2, Thursday 3 December 2026"

INTRO = """
How to use this sheet:
- Post each item at the time shown (WAT). Attach the image named under it. Every post has one.
- "Reply 1, 2..." are a thread: post the main post, then reply to your own post with each part, in order.
- Links always go in a reply, not the main post.
- In the first hour after each post, reply to everyone who replies. Replies are what X rewards most.
- Each day, also leave 10 to 15 real, specific replies on posts from Shopify, ecommerce and build-in-public accounts (from @SplendorBen).
- The two quick join posts (@SplendorBen #2, @Revluma #2) go out only once the new waitlist is live (after the Render redeploy). If it isn't live yet, move them to Day 3.
"""

POSTS = [
    # ------------------------------------------------------------ @SplendorBen
    {
        "account": "founder", "slug": "zero-dollar-servers", "time": "09:00", "kind": "Story thread (the big one)",
        "text": "Revluma runs on two servers: a Node backend and a Python service that does the analysis.\n\nOur budget for them: $0. We're pre-revenue.\n\nThe free plan gives 750 server hours a month. Two servers running all month need 1,488.\n\nHere's how I made it fit \U0001F9F5",
        "thread": [
            "1. Not everything needs to be awake.\n\nThe backend serves the site and the waitlist, so it stays on.\n\nThe Python service only does the heavy analysis. Now it sleeps until there's real work, and wakes up in about a minute when there is.",
            "2. Background jobs can't wake it.\n\nScheduled jobs that need Python skip their turn while it sleeps. The work waits in the database and runs the next time it's awake.\n\nDashboard refreshes never touch it.",
            "3. A short night nap.\n\nThe backend takes 2.5 hours off at night (04:00 to 06:30 in Lagos).\n\nIf someone visits then, the first request takes about a minute, and the page tells them so instead of looking broken.",
            "Result: about half the server hours. Bill still $0. Nothing switched off.\n\nThe lesson: before paying for more, check what actually needs to be running.\n\nRun a Shopify store? Founding Merchants: getrevluma.com/waitlist",
        ],
        "card": {"type": "stats", "eyebrow": "Building in public \u00b7 Day 2", "title": "Two servers. $0. Still running.",
                 "stats": [("$0", "monthly server bill"), ("~50%", "fewer server hours"),
                           ("750", "free hours a month to fit in"), ("2", "servers, both still running")]},
        "note": "Pin this one in place of Day 1's intro if it does well.",
    },
    {
        "account": "founder", "slug": "eleven-to-two", "time": "12:30", "kind": "Lesson (post after the quick join is live)",
        "text": "I emailed about 200 Shopify merchants, each with real fixes for their store.\n\n5 replied. 1 joined the waitlist.\n\nPart of the problem was ours: our waitlist asked 11 required questions before you got a place.\n\nAs of today it asks for 2 things. Your email and your store.",
        "thread": [
            "The full application still exists. It's just optional now, and you keep your place in the queue either way.\n\nAsking for less up front is the oldest advice in the book. I still had to learn it with my own numbers.\n\ngetrevluma.com/waitlist",
        ],
        "card": {"type": "stats", "eyebrow": "Lesson", "title": "From 11 questions to 2.",
                 "stats": [("~200", "personal emails to merchants"), ("5", "replies"),
                           ("1", "waitlist signup"), ("2", "fields to join now")]},
        "note": "Real numbers from the 1 December outreach. Never name the stores.",
    },
    {
        "account": "founder", "slug": "python-job-gate", "time": "15:00", "kind": "Developer post",
        "text": "The gate that cut our server hours.\n\nEvery scheduled job that needs our Python service goes through this gate. If Python is asleep and nobody is using it, the job skips its turn instead of waking it.\n\nNothing is lost. The work waits in Postgres.",
        "card": {"type": "code", "eyebrow": "Developer notes", "title": "Let it sleep.",
                 "filename": "Backend/src/services/pythonPresence.js",
                 "code": r"""function pythonJob(jobName, runPass) {
  return function runPythonJob() {
    if (!backgroundPythonAllowed()) {
      // Asleep and nobody is using it: skip this tick.
      return Promise.resolve({ skipped: 'python_asleep' });
    }
    return runInBackground(jobName, runPass);
  };
}""",
                 "hl": "if (!backgroundPythonAllowed())"},
        "note": "Real code, lightly trimmed (one logging block removed) from Backend/src/services/pythonPresence.js.",
    },
    {
        "account": "founder", "slug": "free-host-hunt", "time": "18:00", "kind": "Story / lesson",
        "text": "Before that fix, I spent a night hunting for a free place to move our Python service.\n\nEvery option I checked either wanted a card, had closed its free tier, or needed a paid plan for what we run.\n\nThe answer wasn't a new host. It was letting the service sleep.",
        "card": {"type": "quote", "eyebrow": "Lesson", "quote": "The answer wasn't a new host.",
                 "note": "It was letting the service sleep until there was real work for it."},
        "note": "Don't name the hosts. Keep it about the lesson.",
    },
    {
        "account": "founder", "slug": "question-free-tier", "time": "21:00", "kind": "Question (gets replies)",
        "text": "Founders building on free tiers: what's the one thing you refuse to pay for until you have revenue?\n\nFor me it's servers. What's yours?",
        "card": {"type": "statement", "eyebrow": "Question for founders",
                 "title": "What won't you pay for before revenue?", "highlight": "before revenue?",
                 "sub": "For me it's servers. Reply on X, I read every answer."},
    },
    {
        "account": "founder", "slug": "day2-wrap", "time": "22:30", "kind": "Day wrap (quote post of @Revluma #5)",
        "text": "Day 2 of building in public, done.\n\n\u2022 Server hours cut in half, bill still $0\n\u2022 Joining the waitlist went from 11 required questions to 2\n\u2022 Every link we share now says where it came from\n\nSmall changes. All shipped.",
        "card": {"type": "list", "eyebrow": "Building in public \u00b7 Day 2", "title": "Day 2, done.", "dark": True,
                 "items": ["Server hours cut in half, bill still $0", "Waitlist: from 11 required questions to 2",
                           "Every link we share now says where it came from"]},
        "note": "Use Quote on @Revluma's 22:00 post and paste this text, with this image. If the quick join isn't live yet, delete the second bullet.",
    },

    # ------------------------------------------------------------ @Revluma
    {
        "account": "brand", "slug": "zero-price-check", "time": "10:00", "kind": "Tip",
        "text": "60-second store check: is anything selling for $0.00 by mistake?\n\nOn your store, go to:\n/collections/all?sort_by=price-ascending\n\nThe cheapest products come first. A $0.00 item at the top that shouldn't be free is a sale you're giving away.",
        "card": {"type": "list", "eyebrow": "60-second store check", "title": "Is anything free by mistake?",
                 "items": ["Open your store's /collections/all page", "Add ?sort_by=price-ascending to the address",
                           "Cheapest products show first", "Anything at $0.00 that shouldn't be? Fix the price"]},
        "note": "The path is written without a domain on purpose, so X doesn't turn the post into a link post.",
    },
    {
        "account": "brand", "slug": "quick-join", "time": "13:30", "kind": "Shipped (post after the quick join is live)",
        "text": "Shipped: joining the Founding Merchants waitlist now takes two fields.\n\nYour work email and your store URL. That's it, and you have your place.\n\nWant to tell us more? The full application is still there, and your place stays the same.\n\nLink in the reply \U0001F447",
        "thread": ["getrevluma.com/waitlist?src=x"],
        "card": {"type": "form", "eyebrow": "Shipped", "title": "Join in under a minute.", "highlight": "under a minute.",
                 "fields": [("Work email", "you@yourstore.com"), ("Shopify store URL", "yourstore.myshopify.com")],
                 "button": "Join the waitlist",
                 "sub": "The full application is optional now. Your place in the queue stays the same."},
    },
    {
        "account": "brand", "slug": "alt-text-export", "time": "16:00", "kind": "Tip",
        "text": "Find every product image with no alt text, in 2 minutes:\n\n1. Shopify admin: Products, then Export\n2. Open the CSV\n3. Look at the Image Alt Text column\n\nEvery blank cell is a photo Google and screen readers can't describe.",
        "card": {"type": "list", "eyebrow": "2-minute store check", "title": "Find images with no alt text",
                 "items": ["Shopify admin: Products, then Export", "Open the CSV in any spreadsheet",
                           "Find the Image Alt Text column", "Every blank cell is an image nobody described"]},
    },
    {
        "account": "brand", "slug": "buy-from-yourself", "time": "19:00", "kind": "Tip (timely)",
        "text": "Before your biggest weeks of the year, buy something from your own store.\n\n\u2022 On your phone, on mobile data\n\u2022 With a discount code\n\u2022 With a real card\n\nThen refund it. Anything that annoyed you is annoying your customers too.",
        "card": {"type": "list", "eyebrow": "December store check", "title": "Buy from your own store",
                 "items": ["Use your phone, on mobile data", "Apply a discount code at checkout",
                           "Pay with a real card", "Refund it, and fix anything that annoyed you"]},
    },
    {
        "account": "brand", "slug": "zero-dollar-servers", "time": "22:00", "kind": "Quote post of @SplendorBen #1",
        "text": "How we run two servers for $0 while we're pre-revenue, and why nothing had to be switched off.\n\nWorth a read if you're building on a free tier.",
        "card": {"type": "statement", "eyebrow": "Behind the scenes", "title": "Pre-revenue. $0 servers. Still running.",
                 "highlight": "Still running.", "sub": "How our founder cut our server hours in half.", "dark": True},
        "note": "Use Quote on @SplendorBen's 09:00 thread and paste this text, with this image.",
    },
    {
        "account": "brand", "slug": "link-tags", "time": "23:00", "kind": "Behind the scenes",
        "text": "Small thing we shipped today: every link we share now carries a tag, like ?src=x or ?src=email.\n\nThe tag only names the channel. It tells us which one actually brings Shopify merchants to the waitlist.\n\nWe'll share what we learn.",
        "card": {"type": "code", "eyebrow": "Behind the scenes", "title": "Which channel works?",
                 "filename": "Links we share",
                 "code": """// X
getrevluma.com/waitlist?src=x

// Email
getrevluma.com/waitlist?src=email

// TikTok
getrevluma.com/waitlist?src=tiktok""",
                 "hl": "?src=x"},
        "note": "Post after the quick join is live (the tag is stored from that release on).",
    },
]

# Day 1: Wednesday 2 December 2026. Times are WAT (UTC+1).
# Rules: every claim is something that happened; no merchant or store names;
# links go in the first reply; no em dashes.

TITLE = "X posting sheet: Day 1, Wednesday 2 December 2026"

INTRO = """
How to use this sheet:
- Post each item at the time shown (WAT). Attach the image named under it.
- "Reply 1, 2..." are a thread: post the main post, then reply to your own post with each part, in order.
- Links always go in a reply, not the main post.
- In the first hour after each post, reply to everyone who replies. Replies are what X rewards most.
- Each day, also leave 10 to 15 real, specific replies on posts from Shopify, ecommerce and build-in-public accounts (from @SplendorBen).
"""

POSTS = [
    # ------------------------------------------------------------ @SplendorBen
    {
        "account": "founder", "slug": "intro", "time": "09:00", "kind": "Intro thread (pin it)",
        "text": "I'm Splendor, founder and developer of Revluma.\n\nWe help Shopify merchants see where their store may be losing revenue, the evidence behind it, and what to fix first.\n\nFrom today I'm building in public. The numbers, the wins and the mistakes.\n\nWhere we are \U0001F9F5",
        "thread": [
            "Where we are today:\n\n\u2022 500+ merged pull requests\n\u2022 Close to 200 Shopify stores reviewed by hand\n\u2022 1 Founding Merchant\n\nSmall numbers. All real.",
            "Why review stores by hand before automating anything?\n\nBecause I want Revluma built on what actually costs merchants sales on real stores, not on a generic checklist.",
            "What you'll see from me:\n\n\u2022 What we ship, the day we ship it\n\u2022 What merchants teach me\n\u2022 My mistakes, with the lesson\n\nRun a Shopify store? Apply to be a Founding Merchant:\ngetrevluma.com/waitlist",
        ],
        "card": {"type": "stats", "eyebrow": "Building in public \u00b7 Day 1", "title": "Building Revluma in public.",
                 "stats": [("500+", "merged pull requests"), ("~200", "Shopify stores reviewed by hand"),
                           ("1", "Founding Merchant"), ("Daily", "updates from today")]},
        "note": "Pin this post to your profile.",
    },
    {
        "account": "founder", "slug": "deliberate", "time": "12:30", "kind": "Story / lesson",
        "text": "I emailed a Shopify merchant: every US tee on his store showed Sold out.\n\nHe said it was deliberate. I apologised for the alarm.\n\nHours later he wrote back: it wasn't. His print provider couldn't ship to the US, so Shopify had nothing to sell there.\n\nThe lesson \U0001F447",
        "thread": [
            "I backed down too fast. He dug deeper.\n\nWhat found the cause was the evidence, not either of our opinions.\n\nSo Revluma shows the evidence behind every finding, and keeps it there until the cause is clear.\n\nWrite-up: getrevluma.com/updates#mistake-or-decision",
        ],
        "card": {"type": "quote", "eyebrow": "Lesson", "quote": "It wasn't deliberate.",
                 "note": "The merchant's second email, hours after the first. Keep the evidence visible until the cause is found."},
        "note": "Anonymised on purpose. Never name the store or the merchant.",
    },
    {
        "account": "founder", "slug": "4-problems", "time": "15:00", "kind": "Value thread",
        "text": "I've reviewed close to 200 Shopify stores by hand.\n\nHere are 4 problems your analytics won't flag, but that quietly cost sales \U0001F9F5",
        "thread": [
            "1. AI-written image alt text nobody checked.\n\nI've seen product photos described as something they clearly aren't. That text is what Google and screen readers get, not the picture.",
            "2. Seasonal banners left up.\n\nA sale or season that ended weeks ago, still on the homepage. It tells shoppers nobody is minding the store.",
            "3. Descriptions that contradict the product.\n\nCopy that says \"available now\" above a variant that says Coming soon. Shoppers trust the button, then trust you less.",
            "4. Sold out by accident.\n\nPrint-on-demand products with Track quantity on and 0 stock. Shopify blocks the sale.\n\n(Even when it looks deliberate, check. I learned that one this week.)",
            "None of these show up as a red number on a dashboard.\n\nThat's the gap I'm building Revluma for. Founding Merchants: getrevluma.com/waitlist",
        ],
        "card": {"type": "list", "eyebrow": "From ~200 store reviews", "title": "4 problems your analytics won't flag",
                 "items": ["Image alt text written by AI and never checked", "Seasonal banners left up after the season",
                           "Descriptions that contradict the product", "Products sold out by accident"]},
    },
    {
        "account": "founder", "slug": "em-dash-test", "time": "18:00", "kind": "Developer post",
        "text": "Our codebase has a test that fails if anyone puts an em dash in the landing page copy.\n\nYes, a unit test. For punctuation.\n\nSmall rules like this keep every word on the site sounding like us.\n\nToo far, or not far enough?",
        "card": {"type": "code", "eyebrow": "Developer notes", "title": "We test our punctuation.",
                 "filename": "src/test/no-em-dash.test.tsx",
                 "code": r"""// House style: no em-dashes anywhere on the landing page.
const EM_DASH = /\u2014|&mdash;|&#8212;/;

describe("Landing copy style", () => {
  it("has no em-dashes in any rendered landing section", () => {
    const { container } = render(<App />);
    expect(container.innerHTML).not.toMatch(EM_DASH);
  });
});""",
                 "hl": "const EM_DASH"},
        "note": "Real code from the repo (Frontend/Landing/src/test/no-em-dash.test.tsx).",
    },
    {
        "account": "founder", "slug": "question", "time": "21:00", "kind": "Question (gets replies)",
        "text": "Shopify store owners: what's one thing you wish your analytics told you, that it doesn't?\n\nI'm building Revluma around the answers, and I read every reply.",
        "card": {"type": "statement", "eyebrow": "Question for Shopify merchants",
                 "title": "What do you wish your analytics told you?", "highlight": "analytics",
                 "sub": "Reply on X. I read every answer."},
    },
    {
        "account": "founder", "slug": "day1-wrap", "time": "22:30", "kind": "Quote post of @Revluma #5",
        "text": "Day 1 of building in public, done.\n\nWe also shipped a public build log tonight: what we ship, what merchants teach us, and what we get wrong.\n\nPlain page. Black, white and one blue.",
        "note": "Use Quote on @Revluma's 22:00 build-log post and paste this text. No image needed: the quoted post shows its image.",
    },

    # ------------------------------------------------------------ @Revluma
    {
        "account": "brand", "slug": "intro", "time": "10:00", "kind": "Intro (pin it)",
        "text": "This is Revluma.\n\nWe investigate your Shopify store data to find potential revenue leaks, show you the evidence, and help you decide what to fix first.\n\nMajor updates land here first. Follow along.",
        "thread": ["Run a Shopify store? Apply to become a Founding Merchant:\ngetrevluma.com/waitlist"],
        "card": {"type": "statement", "eyebrow": "Revluma for Shopify", "title": "Know where your store is losing revenue.",
                 "highlight": "losing revenue.", "sub": "Understand why. Know what deserves attention."},
        "note": "Pin this post to the @Revluma profile.",
    },
    {
        "account": "brand", "slug": "alt-text-check", "time": "13:30", "kind": "Tip",
        "text": "60-second store check:\n\n1. Open your 3 best-selling products\n2. Read the alt text on each image\n3. Does it describe what's actually in the photo?\n\nIf not, that's what Google and screen readers see too. In Shopify: open the product, click the image, then Add alt text.",
        "card": {"type": "list", "eyebrow": "60-second store check", "title": "Check your image alt text",
                 "items": ["Open your 3 best-selling products", "Read the alt text on each image",
                           "Does it describe what's in the photo?", "If not: open the product, click the image, Add alt text"]},
    },
    {
        "account": "brand", "slug": "follow-screen", "time": "16:00", "kind": "Shipped",
        "text": "Shipped: applying to become a Founding Merchant now ends with a follow screen.\n\nX, TikTok, Instagram, LinkedIn. Large tap targets, keyboard friendly, and labelled for screen readers.\n\nMajor updates land on X first. You're in the right place.",
        "card": {"type": "tiles", "eyebrow": "Shipped", "title": "Follow along from the waitlist",
                 "sub": "The new follow screen at the end of the Founding Merchants application."},
    },
    {
        "account": "brand", "slug": "december-check", "time": "19:00", "kind": "Tip (timely)",
        "text": "It's December. 5-minute store check:\n\n\u2022 Fall or Black Friday banner still on your homepage?\n\u2022 Countdown timer stuck at zero?\n\u2022 Holiday shipping cutoffs that don't match your carrier?\n\u2022 Sold-out gifts still featured?\n\nShoppers notice a stale store.",
        "card": {"type": "list", "eyebrow": "December store check", "title": "Is your store still in November?",
                 "items": ["Fall or Black Friday banners still live", "Countdown timers stuck at zero",
                           "Holiday shipping cutoffs that don't match your carrier", "Sold-out gifts still featured"]},
    },
    {
        "account": "brand", "slug": "build-log", "time": "22:00", "kind": "Launch",
        "text": "New: a public build log.\n\nEverything we ship, what Shopify merchants teach us, and what we get wrong. Updated as we build.\n\nLink in the reply \U0001F447",
        "thread": ["getrevluma.com/updates"],
        "card": {"type": "statement", "eyebrow": "New", "title": "Revluma updates: our public build log.",
                 "highlight": "build log.", "sub": "What we ship, what merchants teach us, and what we get wrong.", "dark": True},
    },
    {
        "account": "brand", "slug": "quote-founder", "time": "23:00", "kind": "Quote post of @SplendorBen #3",
        "text": "If you run a Shopify store, this thread from our founder is worth two minutes.",
        "note": "Use Quote on @SplendorBen's 15:00 thread (the 4 problems). No image needed.",
    },
]

BANNERS = [
    {"account": "brand", "title": "Know where your store is losing revenue.",
     "sub": "Revluma for Shopify. Major updates land here first."},
    {"account": "founder", "title": "Building Revluma in public.",
     "sub": "Founder and developer. Daily notes from building a Shopify revenue tool."},
]

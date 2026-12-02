# Day 3: Thursday 3 December 2026. Times are WAT (UTC+1).
# NEW DIRECTION (from 2 Dec): no more generic tips. Every post shows a real
# leak we found on a live Shopify store, a real number from building Revluma,
# or a real lesson. Proof, not advice.
# This sheet REPLACES Day 2's @Revluma tip posts ($0 check, alt text export,
# buy from yourself). Day 2's server thread can go out another day as a
# founder story, or not at all.
#
# Rules: every claim happened; never name a store, owner or product line that
# identifies them; links only in replies; no em dashes; an image on every post.
# We do NOT have connected stores or revenue results yet (checked 2 Dec: only
# our own test stores are connected). Never post "revenue doubled" style
# results until a real merchant has them and says we can share.
#
# Facts used (from emails sent 1 and 2 Dec, read again 2 Dec):
# - Leak 1: product card $34.00; last step of the store's product builder
#   "Standard $49.00", "Total $49.00 AUD". Builder hardcodes AUD while the store
#   converts currency. (Do not claim a % increase: different currencies.)
# - Leak 2: poster sizes listed 50x70, 30x40, 61x91. Card shows the lowest
#   price, product page opens on 50x70: price jumps by about 40% on click.
# - Leak 3: Wed 2 Dec, top bar "Black Friday ... 20% off ... Ends Mon 11/30".
#   Tue 1 Dec, another store: "Cyber Monday Special - 30% OFF... Today Only!".
# - Leak 4: "Set of 5" wax melts priced $0.99; every product weighs 0 g.
# - Leak 5: homepage button "...create your unique piece" opens a collection
#   of smartphone dust plugs.
# - Outreach: 250+ stores emailed by hand over 1 and 2 Dec, each with fixes for
#   that store; 2 waitlist signups; 1 merchant asked us to build a report.
# - A merchant replied that both our suggestions were deliberate choices.

TITLE = "X posting sheet: Day 3, Thursday 3 December 2026 (real leaks, no tips)"

INTRO = """
What changed: we stop posting tips anyone can get from a chatbot. From today
every post is one of three things:
1. A real leak we found on a live Shopify store (no names, ever).
2. A real number from building Revluma, good or bad.
3. A real lesson, usually from a merchant.

How to use this sheet:
- Post each item at the time shown (WAT). Attach the image named under it. Every post has one.
- "Reply 1, 2..." are a thread: post the main post, then reply to your own post with each part, in order.
- Links always go in a reply, never in the main post.
- In the first hour after each post, reply to everyone who replies.
- When someone replies with their store URL: thank them in public, then look at the
  store and send what you find by DM or email, privately. Never post their store.
- Each day, also leave 10 to 15 real replies on posts from Shopify, ecommerce and
  build-in-public accounts (from @SplendorBen).
"""

POSTS = [
    # ------------------------------------------------------------ @SplendorBen
    {
        "account": "founder", "slug": "five-real-leaks", "time": "09:00", "kind": "Thread (the big one, pin it)",
        "text": "I checked more than 200 Shopify stores, one by one this week.\n\nNot looking for advice to give. Looking for leaks: places where a store loses a sale it had already earned.\n\nHere are 5 from live stores. No names. All real \U0001F9F5",
        "thread": [
            "1. The price changes at the last step.\n\nA store's product card said $34. The last step of its product builder said \"Total $49.00 AUD\". The builder ignored the store's currency setting.\n\nThe shopper was ready to pay. Then the number changed.",
            "2. The price jumps the moment you click.\n\nA poster shop's collection page shows the cheapest size. The product page opens on a bigger one.\n\nSo the price goes up about 40% between the click and the page. The fix: list sizes smallest first.",
            "3. A sale that already ended.\n\nWednesday. One store's top bar: \"20% off, ends Mon 11/30\". Another, on Tuesday: \"Cyber Monday, today only\".\n\nShoppers add to cart for a discount that has already ended.",
            "4. Five for the price of one.\n\nA listing titled \"Set of 5\", priced $0.99. Either the title is wrong or the price is.\n\nSame store: every product weighs 0 g. With calculated shipping rates, that can mean undercharging on every order.",
            "5. The button goes to the wrong place.\n\nA jewelry store's homepage button says \"create your unique piece\". It opens a collection of phone dust plugs.\n\nThe shopper asked for one thing and got shown another.",
            "None of these are on a checklist. You find them by going through a store like a shopper would, and by reading its numbers.\n\nThat's what we're building Revluma to do, every day.\n\nRun a Shopify store? Reply with your URL and I'll look at yours.",
        ],
        "card": {"type": "list", "eyebrow": "Found on live Shopify stores", "title": "5 leaks. No checklist would catch them.",
                 "items": ["The price changes at the last step", "The price jumps about 40% on click",
                           "A sale banner two days after the sale", "\"Set of 5\" priced $0.99",
                           "A homepage button to the wrong collection"]},
        "note": "Pin this in place of Day 1's intro. Answer every store URL privately (DM or email), never in public.",
    },
    {
        "account": "founder", "slug": "on-purpose", "time": "12:30", "kind": "Lesson (post after the reply to that merchant has gone out)",
        "text": "A store owner replied to one of my emails this week. Both of my fixes were wrong.\n\nThe brand name I told her to hide is how buyers find her. The code I told her to drop protects her margin.\n\nShe was right. A leak is only a leak if it isn't on purpose.",
        "thread": [
            "What I'm taking from it: when a setting could be a choice, ask before calling it a problem.\n\nThe most useful reply I got this week came from someone who said no.",
        ],
        "card": {"type": "quote", "eyebrow": "Lesson from a merchant",
                 "quote": "A leak is only a leak if it isn't on purpose.",
                 "note": "Both of my fixes were deliberate choices. She was right."},
        "note": "Never name her, her store or the brand. If you'd rather not post this one, skip it.",
    },
    {
        "account": "founder", "slug": "outside-inside", "time": "15:00", "kind": "What Revluma does",
        "text": "From outside a store, I can spot a price that changes at checkout.\n\nWhat I can't see is how many shoppers left at that step, or what it cost.\n\nThat's what Revluma reads once a store connects: checkouts, orders, refunds and stock. The leak, and the number on it.",
        "card": {"type": "statement", "eyebrow": "What we're building",
                 "title": "Outside, you see the leak. Inside, you see what it costs.", "highlight": "what it costs.",
                 "sub": "Revluma reads checkouts, orders, refunds and stock once a store connects."},
    },
    {
        "account": "founder", "slug": "honest-numbers", "time": "18:00", "kind": "Real numbers (for founders and investors)",
        "text": "Our outreach so far, no spin:\n\n\u2022 200+ Shopify stores checked one by one\n\u2022 Every email had fixes for that one store\n\u2022 2 stores joined the waitlist\n\u2022 1 merchant asked us to build them a report\n\nFinding leaks is the easy part. Showing an owner what one costs them is the job.",
        "card": {"type": "stats", "eyebrow": "Building in public", "title": "Our outreach, no spin.",
                 "stats": [("200+", "stores checked one by one"), ("2", "waitlist signups"),
                           ("1", "merchant asked for a report"), ("1", "reply that changed how we build")]},
        "note": "Real numbers from 1 and 2 December. Never name the stores.",
    },
    {
        "account": "founder", "slug": "most-expensive-mistake", "time": "21:00", "kind": "Question (gets replies)",
        "text": "Shopify store owners: what's the most expensive mistake you ever found on your own store, and how long had it been live?\n\nThe one I keep seeing this week: a sale banner still up days after the sale ended.",
        "card": {"type": "statement", "eyebrow": "Question for store owners",
                 "title": "What's the most expensive mistake you found on your own store?", "highlight": "your own store?",
                 "sub": "And how long had it been live? Reply on X, I read every answer."},
    },
    {
        "account": "founder", "slug": "day3-wrap", "time": "22:30", "kind": "Day wrap (quote post of @Revluma #6)",
        "text": "Day 3, done.\n\n\u2022 Stopped posting tips\n\u2022 Started posting real leaks from real stores\n\u2022 Offered to check any store that replies\n\nMore leaks tomorrow.",
        "card": {"type": "list", "eyebrow": "Building in public \u00b7 Day 3", "title": "Day 3, done.", "dark": True,
                 "items": ["Stopped posting tips", "Started posting real leaks from real stores",
                           "Offered to check any store that replies"]},
        "note": "Use Quote on @Revluma's 23:00 post and paste this text, with this image.",
    },

    # ------------------------------------------------------------ @Revluma
    {
        "account": "brand", "slug": "leak-01-last-step", "time": "10:00", "kind": "Leak File #1",
        "text": "Leak File #1: the price changes at the last step.\n\nProduct card: $34.\nLast step of the product builder: \"Total $49.00 AUD\".\n\nThe builder ignored the store's currency setting. The shopper sees a new number right when they're about to pay.",
        "card": {"type": "leak", "eyebrow": "Leak File #1 \u00b7 found on a live store",
                 "title": "The price changes at the last step.",
                 "a_label": "Product card", "a_value": "$34.00",
                 "b_label": "Last step, before paying", "b_value": "$49.00 AUD",
                 "cost": "A different number, in a different currency, at the moment the shopper decides to pay.",
                 "fix": "Show the converted price in the builder, or label the card \"from $49 AUD\"."},
    },
    {
        "account": "brand", "slug": "leak-02-price-jump", "time": "13:30", "kind": "Leak File #2",
        "text": "Leak File #2: the price jumps when you click.\n\nThe collection page shows a poster's cheapest size. The product page opens on a bigger one, about 40% more.\n\nNothing is broken. The sizes are just listed in the wrong order.",
        "card": {"type": "leak", "eyebrow": "Leak File #2 \u00b7 found on a live store",
                 "title": "The price jumps when you click.",
                 "a_label": "Collection page", "a_value": "Cheapest size",
                 "b_label": "Product page opens on", "b_value": "~40% more",
                 "cost": "The first price a shopper sees is not the price they land on.",
                 "fix": "List sizes smallest to largest, so the page opens on the price the card showed."},
    },
    {
        "account": "brand", "slug": "leak-03-ended-sale", "time": "16:00", "kind": "Leak File #3",
        "text": "Leak File #3: the sale ended. The banner didn't.\n\nWednesday, one store's top bar still said \"20% off, ends Mon 11/30\". On Tuesday, another still said \"Cyber Monday, today only\".\n\nShoppers came for a discount that had already ended.",
        "card": {"type": "leak", "eyebrow": "Leak File #3 \u00b7 found on 2 live stores",
                 "title": "The sale ended. The banner didn't.",
                 "a_label": "Top bar, Wed 2 Dec", "a_value": "20% off, ends Mon 11/30",
                 "b_label": "The sale", "b_value": "Ended 2 days ago",
                 "cost": "Shoppers add to cart for a discount that's gone, or decide nobody is running the store.",
                 "fix": "Give every promo banner an end date, or swap in your next message (a Christmas order-by date)."},
    },
    {
        "account": "brand", "slug": "leak-04-set-of-five", "time": "19:00", "kind": "Leak File #4",
        "text": "Leak File #4: five for the price of one.\n\nA listing titled \"Set of 5\", priced $0.99. Either the title is wrong or the price is.\n\nSame store: every product weighs 0 g. If shipping is calculated by weight, that can undercharge on every order.",
        "card": {"type": "leak", "eyebrow": "Leak File #4 \u00b7 found on a live store",
                 "title": "Five for the price of one.",
                 "a_label": "Title", "a_value": "Set of 5",
                 "b_label": "Price", "b_value": "$0.99",
                 "cost": "Either the buyer gets one when they expected five, or the store sells five for the price of one.",
                 "fix": "Check the price against the title, and give every product its real weight."},
    },
    {
        "account": "brand", "slug": "leak-05-wrong-button", "time": "22:00", "kind": "Leak File #5",
        "text": "Leak File #5: the button goes to the wrong place.\n\nA jewelry store's homepage button: \"create your unique piece\".\nWhere it goes: a collection of phone dust plugs.\n\nThe shopper clicked to design jewelry. Most won't go looking for the right page.",
        "card": {"type": "leak", "eyebrow": "Leak File #5 \u00b7 found on a live store",
                 "title": "The button goes to the wrong place.",
                 "a_label": "Homepage button", "a_value": "Create your unique piece",
                 "b_label": "Where it goes", "b_value": "Phone dust plugs",
                 "cost": "The shopper asked for one thing and was shown another, on the homepage.",
                 "fix": "Point the button at the charms collection."},
    },
    {
        "account": "brand", "slug": "check-your-store", "time": "23:00", "kind": "Offer",
        "text": "We're posting real leaks from real Shopify stores, one at a time. No names, ever.\n\nRun a Shopify store and want to know what yours is leaking?\n\nReply with your store URL or DM us. We'll send you what we find, privately.",
        "card": {"type": "statement", "eyebrow": "Free store check", "dark": True,
                 "title": "What is your store leaking?", "highlight": "leaking?",
                 "sub": "Reply with your store URL. We send what we find privately. Your store never appears in our posts."},
        "note": "Only Splendor answers merchants. Look at each store properly before replying: price, promo and broken-path leaks first, never a deliberate choice.",
    },
]

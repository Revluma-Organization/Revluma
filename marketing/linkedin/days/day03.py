# LinkedIn, Day 3: Thursday 3 December 2026. Times are WAT (UTC+1).
# NEW DIRECTION (from 2 Dec): real leaks, real numbers and real lessons. No tips.
# These two posts REPLACE the Thursday posts in days/day02.py (the "$0 servers"
# carousel and the "3 store checks" carousel). Day 2's Friday posts stay as they are.
# Same facts as marketing/x/days/day03.py (read again from the sent emails on
# 2 Dec). Never name a store, owner or identifying product. We have no
# connected merchant stores or revenue results yet, so never claim any.

TITLE = "LinkedIn posting sheet: Day 3, Thursday 3 December 2026 (real leaks, no tips)"

INTRO = """
These two posts replace the Thursday posts on the Day 2 sheet. Friday stays as planned.

What changed: no more tips anyone can get from a chatbot. Every post shows a
leak we actually found on a live Shopify store, a real number from building
Revluma, or a real lesson. Proof, not advice.

How to post a carousel: start a post, tap "+" (or "More"), choose "Add a
document", upload the PDF and type the document title shown. Do NOT upload the
slides as separate images.

The first 60 minutes decide how far a post goes:
1. Publish at the time shown, then post the "First comment" yourself straight away.
2. Stay for the next hour and reply to every comment with a real answer (10+ words).
3. Send the 5 teammates the link in the team group. Each reads the whole carousel
   and comments in their own words: which leak surprised them, or one they have
   seen themselves. Never "Great post!", never the same wording twice.
4. In the 30 minutes before posting, leave 5 thoughtful comments on Shopify,
   ecommerce and founder posts.

When a store owner comments or messages asking you to look at their store:
thank them in public, then send what you find privately. Never post their store.
"""

POSTS = [
    # ================================================================ Splendor, Thursday
    {
        "account": "founder", "slug": "five-real-leaks", "time": "Thu 08:30",
        "kind": "Story + carousel (the big one of the week)",
        "length": (1300, 2200),
        "text": """I checked more than 200 Shopify stores, one by one this week. None of the leaks I found were on a checklist.

A leak, the way I use the word: a place where a store loses a sale it had already earned. The shopper wanted the product. Something on the store stopped them.

Here are five, all from live stores. No names.

1. The price changes at the last step.
The product card said $34. The last step of the store's product builder said "Total $49.00 AUD", because the builder ignored the store's currency setting. The shopper sees a new number at the exact moment they decide to pay.

2. The price jumps when you click.
A poster shop's collection page shows the cheapest size. The product page opens on a bigger one, about 40% more. Nothing is broken. The sizes are just in the wrong order.

3. The sale ended. The banner didn't.
On Wednesday one store's top bar still said "20% off, ends Mon 11/30". Another still said "Cyber Monday, today only" on Tuesday. Shoppers came for a discount that had already ended.

4. Five for the price of one.
A listing titled "Set of 5", priced $0.99. Either the title is wrong or the price is. The same store had every product at 0 g, which can undercharge shipping on every order.

5. The button goes to the wrong place.
A homepage button that says "create your unique piece" opens a collection of phone dust plugs.

None of these would show up in a generic audit. You find them by going through a store the way a shopper does, and by reading its numbers.

One more thing I learned this week: not everything that looks wrong is a leak. A store owner told me two of my fixes were deliberate choices, and she was right. So the rule is to ask before calling something a problem.

This is what we're building Revluma to do for every Shopify store, every day: find the leak, and show what it costs.

If you run a Shopify store, which of these would you have caught on your own?""",
        "first_comment": (
            "Run a Shopify store and want me to look at yours? Comment or message me your store URL "
            "and I'll send you what I find, privately.\n\n"
            "Founding Merchant spots: https://getrevluma.com/waitlist?src=linkedin"
        ),
        "media": {"type": "carousel", "doc_title": "5 leaks I found on live Shopify stores", "slides": [
            {"kind": "cover", "eyebrow": "Found on live Shopify stores", "title": "5 leaks. No checklist would catch them.",
             "highlight": "No checklist", "sub": "From more than 200 stores I checked one by one this week. No names. All real.",
             "cue": "Swipe"},
            {"kind": "leak", "eyebrow": "Leak 1 of 5", "title": "The price changes at the last step.",
             "a_label": "Product card", "a_value": "$34.00",
             "b_label": "Last step, before paying", "b_value": "$49.00 AUD",
             "cost": "A different number, in a different currency, at the moment the shopper decides to pay.",
             "fix": "Show the converted price in the builder, or label the card \"from $49 AUD\"."},
            {"kind": "leak", "eyebrow": "Leak 2 of 5", "title": "The price jumps when you click.",
             "a_label": "Collection page", "a_value": "Cheapest size",
             "b_label": "Product page opens on", "b_value": "~40% more",
             "cost": "The first price a shopper sees is not the price they land on.",
             "fix": "List sizes smallest to largest."},
            {"kind": "leak", "eyebrow": "Leak 3 of 5", "title": "The sale ended. The banner didn't.",
             "a_label": "Top bar, Wed 2 Dec", "a_value": "20% off, ends Mon 11/30",
             "b_label": "The sale", "b_value": "Ended 2 days ago",
             "cost": "Shoppers add to cart for a discount that's gone, or decide nobody is running the store.",
             "fix": "Give every promo banner an end date, or swap in a Christmas order-by date."},
            {"kind": "leak", "eyebrow": "Leak 4 of 5", "title": "Five for the price of one.",
             "a_label": "Title", "a_value": "Set of 5",
             "b_label": "Price", "b_value": "$0.99",
             "cost": "Either the buyer gets one when they expected five, or the store sells five for the price of one.",
             "fix": "Check the price against the title, and give every product its real weight."},
            {"kind": "leak", "eyebrow": "Leak 5 of 5", "title": "The button goes to the wrong place.",
             "a_label": "Homepage button", "a_value": "Create your unique piece",
             "b_label": "Where it goes", "b_value": "Phone dust plugs",
             "cost": "The shopper asked for one thing and was shown another, on the homepage.",
             "fix": "Point the button at the right collection, and click every homepage button after each change."},
            {"kind": "cover", "eyebrow": "One more lesson", "title": "Not everything that looks wrong is a leak.",
             "highlight": "is a leak.",
             "sub": "A store owner told me two of my fixes were deliberate choices. She was right. Ask before calling it a problem."},
            {"kind": "cover", "eyebrow": "Your turn", "title": "Which one would you have caught?", "highlight": "caught?",
             "sub": "Run a Shopify store? Send me your URL and I'll tell you what I find, privately.", "dark": True},
        ]},
        "note": "Pin this to your profile's Featured section after posting. Never name a store from these examples.",
    },

    # ================================================================ Revluma page, Thursday
    {
        "account": "brand", "slug": "leak-file-01", "time": "Thu 12:30",
        "kind": "Leak File #1 (start of a weekly series)",
        "length": (700, 1600),
        "text": """Leak File #1: the price changes at the last step.

We found this on a live Shopify store this week.

The product card showed $34. The store's product builder, on its very last step, showed "Total $49.00 AUD".

The store converts prices to the shopper's currency. The builder doesn't. So a shopper who decided to buy at $34 meets a different number, in a different currency, at the moment they're about to pay.

Nothing looks broken to the owner. Every page loads. Orders still come in. The leak only shows up when you go through the store as a shopper from another country, or when you look at how many people leave at that step.

The fix is small: show the converted price in the builder, or label the card "from $49 AUD" so nobody is surprised.

Leak Files is a new series. Every post is something we found on a real store, with no names. No tips, no theory.

If you run a Shopify store: when did you last go through your own checkout from another country?""",
        "first_comment": (
            "Want us to check your store for leaks like this? Message the page with your store URL. "
            "We send what we find privately, and your store never appears in our posts.\n\n"
            "https://getrevluma.com/waitlist?src=linkedin-co"
        ),
        "media": {"type": "image", "card": {
            "kind": "leak", "eyebrow": "Leak File #1 \u00b7 found on a live store",
            "title": "The price changes at the last step.",
            "a_label": "Product card", "a_value": "$34.00",
            "b_label": "Last step, before paying", "b_value": "$49.00 AUD",
            "cost": "A different number, in a different currency, at the moment the shopper decides to pay.",
            "fix": "Show the converted price in the builder, or label the card \"from $49 AUD\"."}},
        "extras": [
            {"label": "Thu 16:00 \u00b7 Revluma page reposts Splendor's 08:30 post with thoughts",
             "text": "Five leaks our founder found on live Shopify stores this week. Number 3 is the one we keep seeing in December."},
        ],
    },
]

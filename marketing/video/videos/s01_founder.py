"""
Series: "Your Life As A Founder" (story format, see STORY_SERIES.md)
Episode 1 (Part 1): server shut down over $7, 200 stores, 200 emails, 5 replies, one sign-up.

Audience: everyone (TikTok and Reels first), so no tech words. Every line is a
real event from the marketing/x and marketing/linkedin posts:
  backend suspended $7 short; ~200 stores checked by hand for leaks; the
  jewelry button that opened phone dust plugs; ~200 personal emails with real
  fixes -> 5 replies -> 1 joined; "sold out on purpose", then hours later "it
  wasn't"; "both of your fixes were wrong", she was right; a night hunting for
  a free host (all wanted a card or a paid plan); the server that sleeps
  04:00-06:30 Lagos time; the bill still $0.

Pacing rules for 60 s+ that feels like 10 s: a cut every ~2 s (reaction swaps
plus punch-ins on key words), a re-hook every 10-15 s ("Then it gets weird",
"And the server?"), a small payoff every few seconds, and the thread planted
at the start ("one customer") paid off at the end.

Render:  python3 marketing/video/story.py marketing/video/videos/s01_founder.py
"""
from story import Scene, Shot

ID = "s01"
TITLE = "Your Life As A Founder"
SUBTITLE = "Part 1"
END_TEXT = "What's the most broke thing you've done for your dream?"

# Prepended to every image prompt. Keep these identical across the whole series.
# Master character reference: assets/character/splendor.png (chosen by Splendor).
STYLE = (
    "2D anime-style illustration in exactly the same art style as the reference character image: "
    "clean dark outlines, cel shading with soft shadow shapes, realistic proportions, muted natural colours, "
    "detailed believable background, wide 3:2 landscape composition, the character fully inside the frame, "
    "no captions, no speech bubbles, no watermark. Not 3D, not chibi."
)
CHARACTER = (
    "The main character is Splendor, exactly as in the reference character image: a slim young Nigerian man "
    "with light brown skin, short curly black hair with faded sides, black rectangular glasses, a black "
    "smartwatch on his wrist, a plain black hoodie with drawstrings, grey joggers and a black backpack. "
    "Same face, hair, glasses and outfit in every scene."
)

FACE = {  # punch-in targets (cx, cy, zoom) per picture
    "06a": (0.53, 0.30, 2.2), "06a_screen": (0.26, 0.52, 2.0),
    "01c": (0.51, 0.30, 2.0), "02a": (0.55, 0.32, 1.9), "02b_face": (0.62, 0.30, 2.0),
    "02b_screen": (0.40, 0.52, 2.1), "03a": (0.57, 0.38, 2.0), "04a": (0.54, 0.28, 2.0), "04a_screen": (0.27, 0.55, 2.0),
    "04b": (0.54, 0.26, 2.0), "05a": (0.74, 0.25, 2.0), "08a_server": (0.30, 0.47, 2.0),
    "08b": (0.64, 0.38, 1.7), "10a": (0.62, 0.22, 1.9),
}

SCENES = [
    Scene(
        "You're a founder in Nigeria. Your server just got shut down. Over seven dollars.",
        [
            Shot("06a_suspended.png", zoom=FACE["06a"], prompt="Punch-in: his shocked face in the red glow (first frame)."),
            Shot("06a_suspended.png", at="shut", prompt="Laptop glows red with a warning; he freezes mid-sip, tea spilling."),
            Shot("06b_wallet.png", at="seven", prompt="Wallet upside down: one coin and a moth fall out. Deadpan."),
        ],
    ),
    Scene(
        "And all you wanted was one thing. One customer.",
        [
            Shot("01c_desk.png", prompt="Night, his small bedroom, chin on hand at the desk, hopeful."),
            Shot("02_one.png", at="one", prompt="Close-up: he holds up one finger to the viewer."),
        ],
    ),
    Scene(
        "So you check two hundred online stores, one by one, looking for mistakes that cost them money.",
        [
            Shot("02a_stores.png", prompt="Floating shop windows all around him, a very long checklist."),
            Shot("01b_prs.png", at="one", prompt="Buried in a mountain of green check-mark cards (stores checked)."),
            Shot("02a_stores.png", at="looking", zoom=FACE["02a"], prompt="Punch-in: his focused face."),
        ],
    ),
    Scene(
        "A jewelry store's button opens... phone dust plugs.",
        [
            Shot("02b_dustplugs.png", zoom=FACE["02b_face"], prompt="Punch-in: he squints, one eyebrow up."),
            Shot("02b_dustplugs.png", at="phone", zoom=FACE["02b_screen"], prompt="Punch-in: the screen full of dust plugs."),
        ],
    ),
    Scene(
        "You email every owner with real fixes. Two hundred emails. Five reply.",
        [
            Shot("03a_emails.png", prompt="A storm of envelopes flies out of the laptop."),
            Shot("03a_emails.png", at="two", zoom=FACE["03a"], prompt="Punch-in: his proud grin."),
            Shot("03b_five.png", at="five", prompt="Quiet room, envelopes on the floor, an empty inbox, a cricket."),
        ],
    ),
    Scene(
        "Then it gets weird. One says his products are sold out on purpose. You say sorry. "
        "Hours later, he writes back. They weren't.",
        [
            Shot("04a_sorry.png", prompt="Afternoon, he bows to the laptop, apologising."),
            Shot("04a_sorry.png", at="products", zoom=FACE["04a_screen"], prompt="Punch-in: the email on the laptop."),
            Shot("04a_sorry.png", at="sorry", zoom=FACE["04a"], prompt="Punch-in: embarrassed smile, sweat drop."),
            Shot("04b_twist.png", at="hours", prompt="Evening, clock at 8, he points at a new email, jaw dropped."),
            Shot("04b_twist.png", at="they", zoom=FACE["04b"], prompt="Punch-in: jaw drop."),
        ],
    ),
    Scene(
        "Another says both your fixes are wrong. She's right.",
        [
            Shot("05a_wrong.png", prompt="On the bed reading his phone, wincing."),
            Shot("05a_wrong.png", at="wrong", zoom=FACE["05a"], prompt="Punch-in: the wince."),
            Shot("05b_right.png", at="she's", prompt="He nods humbly and writes the lesson in a notebook."),
        ],
    ),
    Scene(
        "And the server? You stay up all night hunting for a free one. Every one wants a card or a paid plan.",
        [
            Shot("06a_suspended.png", zoom=FACE["06a_screen"], prompt="Callback: the red warning screen."),
            Shot("07a_night.png", at="stay", prompt="3 AM, dark room, dozens of tabs, tired eyes."),
            Shot("07b_cards.png", at="every", prompt="Card pop-ups pile up; forehead on the desk."),
        ],
    ),
    Scene(
        "So you teach your server to sleep, four to six thirty every morning. The bill? Still zero.",
        [
            Shot("08a_sleep.png", prompt="Dawn: the server box asleep in a sleep mask, he snores next to it."),
            Shot("08a_sleep.png", at="four", zoom=FACE["08a_server"], prompt="Punch-in: the sleeping server, Zzz."),
            Shot("08b_zero.png", at="bill", prompt="Morning: he holds up a $0.00 bill, thumbs up."),
            Shot("08b_zero.png", at="still", zoom=FACE["08b"], prompt="Punch-in: the $0.00 bill and his grin."),
        ],
    ),
    Scene(
        "Then, finally, one store signs up. Just one.",
        [
            Shot("01c_desk.png", zoom=FACE["01c"], prompt="Punch-in: waiting at the desk."),
            Shot("10a_joins.png", at="signs", prompt="He jumps up celebrating, sticky-note confetti, a green notification."),
            Shot("10a_joins.png", at="just", zoom=FACE["10a"], prompt="Punch-in: pure joy."),
        ],
    ),
]

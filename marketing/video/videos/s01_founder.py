"""
Series: "Your Life As A Founder" (story format, see STORY_SERIES.md)
Episode 1: the first month of building Revluma in public.

Every line is a real event from marketing/x and marketing/linkedin posts:
  500+ merged PRs, ~200 stores checked by hand, the jewelry button that opened
  phone dust plugs, ~200 personal emails -> 5 replies -> 1 joined, the "sold
  out on purpose" merchant, "both of my fixes were wrong", the backend
  suspended $7 short, a night hunting for a free host, the 04:00-06:30 Lagos
  nap and the $0 bill, the em-dash unit test.

Render:  python3 marketing/video/story.py marketing/video/videos/s01_founder.py
"""
from story import Scene, Shot

ID = "s01"
TITLE = "Your Life As A Founder"
END_TEXT = "Which tier are you?"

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

SCENES = [
    Scene(
        "You, a founder. Zero dollar server budget. Five hundred pull requests. "
        "You just want one store to sign up.",
        [
            Shot("01a_tiers.png", move="fit", prompt=(
                "Tier chart on a plain white background: four versions of the main character standing side by side, "
                "full width, each with a small label under it: 'Idea Guy' (holding a notebook, hoodie), 'Builder' "
                "(laptop under arm), 'Founder' (black t-shirt, backpack, confident), 'Funded' (blazer, sunglasses, "
                "joking). Very wide 3:1 image.")),
            Shot("01b_prs.png", at="five", prompt=(
                "The main character sits cross-legged on the floor of his room with his laptop, buried up to his "
                "chest in a mountain of green paper cards with check marks (merged pull requests), smiling, tired.")),
            Shot("01c_desk.png", at="just", prompt=(
                "Night, a small bedroom in Nigeria. The main character sits at a simple desk with a laptop, chin on "
                "his hand, hopeful, staring at an empty sign-ups dashboard. Phone charging, a fan, a plastic chair.")),
        ],
    ),
    Scene(
        "You check two hundred stores by hand. A jewelry store's button opens phone dust plugs.",
        [
            Shot("02a_stores.png", prompt=(
                "The main character at his laptop surrounded by floating browser windows of many different online "
                "shops, ticking items off a long paper checklist, focused.")),
            Shot("02b_dustplugs.png", at="jewelry", prompt=(
                "Close-up over his shoulder: the laptop shows a shop page full of tiny phone dust plugs instead of "
                "jewelry. He squints at the screen, one eyebrow up, completely confused.")),
        ],
    ),
    Scene(
        "You send two hundred emails, each with real fixes. Five people reply.",
        [
            Shot("03a_emails.png", prompt=(
                "A storm of paper envelopes flying out of his laptop screen across the room, he types fast, "
                "proud and energetic.")),
            Shot("03b_five.png", at="five", prompt=(
                "Same room, quiet. He stares blankly at a nearly empty inbox on the laptop. A single cricket sits on "
                "the desk. Deadpan, comedic.")),
        ],
    ),
    Scene(
        "One says his products are sold out on purpose. You apologise. Hours later, it wasn't.",
        [
            Shot("04a_sorry.png", prompt=(
                "He bows politely to his laptop with both hands together, apologising, embarrassed smile. "
                "Afternoon light.")),
            Shot("04b_twist.png", at="hours", prompt=(
                "Evening, the wall clock shows hours later. He leans into the laptop reading a new email, "
                "jaw dropped, eyes wide, pointing at the screen.")),
        ],
    ),
    Scene(
        "Another says both of your fixes were wrong. She was right.",
        [
            Shot("05a_wrong.png", prompt=(
                "He reads an email on his phone, wincing, as if hit by the words. Comedic sweat drop.")),
            Shot("05b_right.png", at="she", prompt=(
                "He nods humbly and writes a lesson in his notebook, a small smile, accepting he was wrong.")),
        ],
    ),
    Scene(
        "Your backend gets suspended. You're seven dollars short.",
        [
            Shot("06a_suspended.png", prompt=(
                "The laptop screen glows red with a big warning symbol. He freezes mid-sip of tea, shocked, "
                "the mug tilting.")),
            Shot("06b_wallet.png", at="seven", prompt=(
                "He turns his pockets and an open wallet upside down over the desk; a single coin and a moth fall "
                "out. Comedic.")),
        ],
    ),
    Scene(
        "You spend all night hunting for a free host. Every one wants a card or a paid plan.",
        [
            Shot("07a_night.png", prompt=(
                "3 AM, a dark room lit only by the laptop. He has twenty browser tabs open, tired eyes, "
                "a cold cup of tea, a phone showing the time.")),
            Shot("07b_cards.png", at="every", prompt=(
                "Pop-up windows asking for a credit card pile up on the screen. He rests his forehead on the desk "
                "in defeat.")),
        ],
    ),
    Scene(
        "So you let the server sleep. Four to six thirty every morning, Lagos time. The bill stays at zero.",
        [
            Shot("08a_sleep.png", prompt=(
                "Dawn. A small cute server box with a sleep mask sleeps under a tiny blanket on the desk, "
                "'Zzz' floating above it. He sleeps in his chair next to it, also snoring.")),
            Shot("08b_zero.png", at="bill", prompt=(
                "Morning sunlight. He holds up a printed bill that clearly shows 0.00, grinning proudly at the "
                "viewer, thumbs up.")),
        ],
    ),
    Scene(
        "You even write a test that fails if anyone types an em dash.",
        [
            Shot("09a_emdash.png", prompt=(
                "He points proudly at his laptop: code on screen with a big red failed test and a long dash "
                "character highlighted. A friend on the bed behind him looks at him like he is crazy.")),
        ],
    ),
    Scene(
        "Then, finally, one store joins.",
        [
            Shot("10a_joins.png", prompt=(
                "Night, his small bedroom. He jumps out of his chair celebrating alone, arms up, mouth open in joy. "
                "The laptop shows a single green notification. Confetti made of sticky notes.")),
        ],
    ),
]

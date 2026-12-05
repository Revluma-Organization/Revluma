"""
Series: "Your Life As A Founder", Part 2
"I Built an AI That Investigates Why Customers Don't Buy"  (Splendor's script, read by voice-04)

Full-frame anime documentary style, rendered with cine.py (not the band layout of Part 1).
Six beats: mystery -> the shopper who leaves -> investigation -> pattern -> Revluma (REAL
screenshots only) -> closing.

Rules from the script:
  * same character in every shot (assets/character/splendor.png);
  * the product part uses real Revluma screens only, put them in assets/s02/screens/
    (command_center, store_performance, evidence, rev_intelligence, next_steps .png);
    a missing one renders as a yellow "REAL SCREENSHOT NEEDED" card, never as made-up UI;
  * the pattern is shown as a POSSIBLE discovery, not a proven cause;
  * no music (Splendor's call): voice + generated sound effects only.

Render:
    python3 marketing/video/cine.py marketing/video/videos/s02_investigate.py --sheet
    python3 marketing/video/cine.py marketing/video/videos/s02_investigate.py --res 2160
"""
from cine import AMBER, CYAN, RED, Fx, Scene, Shot

ID = "s02"
TITLE = "I Built an AI That Investigates Why Customers Don't Buy"
LEAD = 1.3          # dark screen + notification before the first word
TAIL = 4.6          # final line + end card after the last word
COVER_T = 3.2
CAPTION_Y = 1395    # layout px (bottom safe zone starts at 1500)
SCREEN_BG = "p2_07_digital_store.png"
END_CARD = {"dur": 2.7, "logo": "Frontend/assets/images/Revluma-logo.png", "name": "Revluma", "url": "getrevluma.com"}

HIGHLIGHT = {"visitor", "product", "cart", "checkout", "disappear", "everything", "question", "traffic",
             "page", "repeatedly", "pattern", "revluma", "evidence", "next", "data", "understand",
             "investigates", "investigating", "abandoned", "journeys"}

# image-space points used by the camera (cx, cy, zoom)
WIDE = (0.5, 0.5, 1.0)

SCENES = [
    # ---------------------------------------------------------------- 1. mystery
    Scene("vo_01.wav",
          "Imagine someone visits your online store today. They find a product they like.",
          [
              Shot("p2_01_dark_desk.png", cam=((0.56, 0.47, 1.0), (0.66, 0.44, 1.45))),
              Shot("p2_02_glasses.png", at="store", cam=((0.5, 0.46, 1.0), (0.55, 0.48, 1.16)), tr="flash"),
              Shot("p2_03_shopper_browse.png", at="find", cam=((0.42, 0.45, 1.5), (0.5, 0.45, 1.08)), tr="fade"),
          ],
          [
              Fx("pulse", text="p2_01_dark_desk.png", pos=(0.905, 0.385), color=(80, 255, 140), dur=9, dt=-1.3),
              Fx("title", at="someone", text="ONE VISITOR.", until="they", size=104),
              Fx("title", at="product", text="ONE POTENTIAL SALE.", dur=2.4, size=92),
          ]),
    # ---------------------------------------------------------------- 2. the shopper leaves
    Scene("vo_02.wav",
          "They add it to their cart. They even begin checkout. But then... they disappear.",
          [
              Shot("p2_04_shopper_cart.png", cam=((0.55, 0.45, 1.1), (0.58, 0.52, 1.55))),
              Shot("p2_04_shopper_cart.png", at="begin", cam=((0.56, 0.4, 1.9), (0.56, 0.42, 2.2)), shake=10),
              Shot("p2_05_shopper_gone.png", at="disappear", cam=((0.6, 0.6, 1.25), (0.66, 0.68, 1.65)), tr="glitch"),
          ],
          [
              Fx("tag", at="cart", text="ADDED TO CART", pos=(0.5, 0.62), color=CYAN, until="but"),
              Fx("tag", at="checkout", text="CHECKOUT STARTED", pos=(0.5, 0.67), color=CYAN, until="but"),
              Fx("title", at="disappear", text="LOST.", style="glitch", color=RED, size=170, dur=1.35),
          ]),
    # ---------------------------------------------------------------- the data
    Scene("vo_03.wav",
          "Your store records everything that happened. The visit. The product views. The cart activity. The abandoned checkout.",
          [
              Shot("p2_06_timeline.png", cam=((0.45, 0.4, 1.0), (0.4, 0.42, 1.12)), tr="fade"),
              Shot("p2_06_timeline.png", at="visit", cam=((0.2, 0.55, 1.7), (0.2, 0.55, 1.95))),
              Shot("p2_06_timeline.png", at="abandoned", cam=((0.48, 0.32, 1.9), (0.48, 0.32, 2.15)), shake=8),
          ],
          [
              Fx("timeline", at="visit", dt=-0.25, dur=5.3, pos=(0.5, 0.25),
                 items=(("VISIT", "visit"), ("PRODUCT\nVIEWS", "product"), ("CART", "cart"), ("CHECKOUT", "abandoned"))),
          ],
          pre=0.3),
    # ---------------------------------------------------------------- 2b. the question
    Scene("vo_04.wav",
          "But there's one important question the numbers don't automatically answer.",
          [
              Shot("p2_02_glasses.png", cam=((0.5, 0.45, 1.05), (0.5, 0.47, 1.2))),
              Shot("p2_06_timeline.png", at="numbers", cam=((0.44, 0.3, 1.8), (0.46, 0.31, 2.0))),
          ],
          [
              Fx("title", at="question", text="WHY DID|THEY LEAVE?", size=118, dur=3.4, pos=(0.5, 0.3)),
          ],
          pre=0.25),
    # ---------------------------------------------------------------- 3. investigation
    Scene("vo_05.wav",
          "Was the visitor coming from the wrong traffic source? Was the product page failing to answer their questions?",
          [
              Shot("p2_07_digital_store.png", cam=((0.5, 0.58, 1.0), (0.5, 0.5, 1.16)), tr="flash"),
              Shot("p2_07_digital_store.png", at="traffic", cam=((0.26, 0.18, 2.4), (0.27, 0.19, 2.65)), tr="whip"),
              Shot("p2_07_digital_store.png", at="product", cam=((0.13, 0.64, 2.5), (0.14, 0.63, 2.75)), tr="whip"),
              Shot("p2_13_glasses_lines.png", at="answer", cam=((0.55, 0.47, 1.0), (0.62, 0.47, 1.25))),
          ],
          [
              Fx("title", text="DON'T GUESS.", size=120, dur=1.7, pos=(0.5, 0.3)),
              Fx("tag", at="traffic", text="TRAFFIC SOURCE?", pos=(0.5, 0.62), color=CYAN, until="was"),
              Fx("tag", at="product", text="PRODUCT PAGE?", pos=(0.5, 0.62), color=CYAN, dur=2.2),
          ],
          pre=0.55),
    Scene("vo_06.wav",
          "Did something happen between adding to cart and reaching checkout? Or is this happening repeatedly to other customers?",
          [
              Shot("p2_08_clue_touch.png", cam=((0.5, 0.5, 1.05), (0.5, 0.55, 1.3)), tr="whip"),
              Shot("p2_08_clue_touch.png", at="checkout", cam=((0.5, 0.33, 2.0), (0.5, 0.33, 2.25)), shake=6),
              Shot("p2_09_pattern.png", at="repeatedly", cam=((0.62, 0.35, 1.7), (0.55, 0.47, 1.0)), tr="flash"),
          ],
          [
              Fx("tag", at="between", text="CART TO CHECKOUT?", pos=(0.5, 0.62), color=CYAN, until="or"),
              Fx("tag", at="repeatedly", text="REPEATED?", pos=(0.5, 0.62), color=AMBER, dur=2.0),
              Fx("title", at="customers", text="INVESTIGATE.", size=124, dur=1.9, pos=(0.5, 0.3), dt=0.1),
          ],
          pre=0.15),
    # ---------------------------------------------------------------- 4. pattern
    Scene("vo_07.wav",
          "One abandoned checkout might mean very little. But when the same behaviour appears across multiple customer "
          "journeys, it could reveal a deeper problem. That's when individual events become a pattern worth investigating.",
          [
              Shot("p2_05_shopper_gone.png", cam=((0.68, 0.7, 2.0), (0.68, 0.7, 2.3)), tr="black"),
              Shot("p2_05_shopper_gone.png", at="might", cam=((0.5, 0.5, 1.02), (0.5, 0.53, 1.14))),
              Shot("p2_09_pattern.png", at="same", cam=((0.5, 0.62, 1.0), (0.56, 0.5, 1.12)), tr="whip"),
              Shot("p2_13_glasses_lines.png", at="deeper", cam=((0.72, 0.47, 1.5), (0.72, 0.47, 1.85))),
              Shot("p2_09_pattern.png", at="individual", cam=((0.7, 0.32, 1.4), (0.725, 0.29, 2.0)), tr="flash"),
          ],
          [
              Fx("title", at="one", text="ONE EVENT|IS A CLUE.", size=110, until="same", style="soft", pos=(0.5, 0.3)),
              Fx("tag", at="multiple", text="MULTIPLE JOURNEYS", pos=(0.5, 0.62), color=CYAN, until="deeper"),
              Fx("pulse", text="p2_09_pattern.png", at="same", pos=(0.725, 0.28), color=AMBER, dur=14),
              Fx("tag", at="individual", text="POSSIBLE PATTERN", pos=(0.5, 0.62), color=AMBER, dur=3.5),
              Fx("title", at="pattern", text="REPEATED BEHAVIOUR|IS A PATTERN.", size=96, dur=2.6, pos=(0.5, 0.2), dt=-0.1),
          ],
          pre=0.55),
    # ---------------------------------------------------------------- 5. Revluma (real product only)
    Scene("vo_08.wav",
          "That's why we're building Revluma. An AI-powered operational intelligence platform that investigates Shopify "
          "store data, connects the evidence, identifies where revenue opportunities may be slipping away, and helps "
          "merchants understand what to do next.",
          [
              Shot("video:Frontend/assets/videos/rev-intell-orb-1080.mp4", cam=((0.5, 0.44, 0.82), (0.5, 0.44, 0.95)), tr="black"),
              Shot("p2_10_present.png", at="aipowered", cam=((0.5, 0.5, 1.0), (0.52, 0.5, 1.06)), tr="flash",
                   panel=("command_center", (0.42, 0.31, 0.80), 0.05)),
              Shot("screen:store_performance", at="shopify", cam=((0.5, 0.5, 1.0), (0.5, 0.45, 1.12)), tr="whip"),
              Shot("screen:evidence", at="connects", cam=((0.5, 0.5, 1.0), (0.52, 0.42, 1.14)), tr="whip"),
              Shot("screen:rev_intelligence", at="identifies", cam=((0.5, 0.42, 0.92), (0.5, 0.56, 1.02)), tr="whip"),
              Shot("screen:next_steps", at="helps", cam=((0.5, 0.5, 1.0), (0.56, 0.6, 1.15)), tr="whip"),
          ],
          [
              Fx("title", at="revluma", text="REVLUMA", size=130, dur=2.0, pos=(0.5, 0.2), dt=0.05),
              Fx("title", at="shopify", text="KNOW WHAT MATTERS.", size=92, until="connects", pos=(0.5, 0.21)),
              Fx("title", at="identifies", text="UNDERSTAND WHY.", size=100, until="helps", pos=(0.5, 0.21)),
              Fx("title", at="helps", text="TAKE ACTION.", size=110, dur=2.6, pos=(0.5, 0.21)),
          ],
          pre=0.7),
    # ---------------------------------------------------------------- 6. closing
    Scene("vo_09.wav",
          "Because your store doesn't just need more data. It needs someone to understand what that data is telling you.",
          [
              Shot("p2_11_close_laptop.png", cam=((0.6, 0.42, 1.45), (0.56, 0.42, 1.2)), tr="black"),
              Shot("p2_12_walk.png", at="someone", cam=((0.5, 0.55, 1.0), (0.5, 0.3, 1.7)), tr="fade"),
          ],
          [
              Fx("title", at="data", text="THE DATA WAS|ALWAYS THERE.", size=100, until="someone", style="soft", pos=(0.5, 0.25)),
              Fx("title", at="telling", text="THE EXPLANATION|WAS MISSING.", size=96, dur=3.4, style="soft", pos=(0.5, 0.25)),
          ],
          pre=0.6),
]


def SOUND(ep):
    """Sound effects that are not tied to a transition or a title."""
    s9 = next(s for s in ep.scenes if s.vo == "vo_09.wav")
    s8 = next(s for s in ep.scenes if s.vo == "vo_08.wav")
    return [
        (0.35, "ping"),
        (0.9, "typing"),
        (ep.word_time("vo_03.wav", "records"), "typing"),
        (s8.start - s8.pre - 1.0, "riser"),
        (s9.start - s9.pre + 0.55, "close"),
        (ep.total - END_CARD["dur"] + 0.3, "hit"),
    ]

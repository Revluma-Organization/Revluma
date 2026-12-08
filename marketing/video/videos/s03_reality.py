"""
Series: "Your Life As A Founder", Part 3
"Nobody Tells You What Building a Startup Actually Feels Like"  (Splendor's script, word for word, read by voice-04)

Same cinematic renderer and look as Part 2 (cine.py): full-frame anime stills with camera moves,
anime transitions, animated typography on key words, voice + generated sound effects, NO music.

Story shape:
  hook (3 AM, alone)  ->  the highlight reel everyone sees  ->  the stage vs backstage  ->
  the reality montage (errors, failed plans, silence, the one lit window in a sleeping city)  ->
  sunrise: showing up anyway  ->  execution / resilience / belief  ->  keep going (morning street)  ->
  his question to the viewer, with a callback to the stage/backstage picture  ->  end card.

Character: assets/character/splendor.png (Splendor's portrait). Every picture was generated from it.
Pictures (assets/s03/img, 768x1376, upscaled 4x into img4k with upscale.py):
  p3_01_3am_desk      dark bedroom at 3 AM, screen glow
  p3_02_feed          phone bursting with celebrations in a dark room
  p3_03_backstage     bright empty stage above, him backstage in the dark with a laptop
  p3_04_error_glasses red error reflections in his glasses
  p3_05_failed        head in hands, crossed-out whiteboard, crumpled paper
  p3_06_unanswered    on the bed, empty chat, floating question marks
  p3_07_one_window    sleeping Lagos-like city, one lit window with him inside
  p3_08_sunrise       still at the desk at sunrise, mug, notebook of plans
  p3_09_walk          morning street, walking to camera with the backpack
  p3_10_ask           on the sofa, looking straight at the viewer

Render:
    python3 marketing/video/cine.py marketing/video/videos/s03_reality.py --sheet
    python3 marketing/video/cine.py marketing/video/videos/s03_reality.py --res 2160
"""
from cine import AMBER, CYAN, RED, Fx, Scene, Shot

ID = "s03"
TITLE = "Nobody Tells You What Building a Startup Actually Feels Like"
LEAD = 1.1          # keyboard in the dark before the first word
TAIL = 4.4          # last line breathes, then the end card
COVER_T = 2.6
CAPTION_Y = 1395    # layout px (bottom safe zone starts at 1500)
END_CARD = {"dur": 2.7, "logo": "Frontend/assets/images/Revluma-logo.png", "name": "Revluma", "url": "getrevluma.com"}

HIGHLIGHT = {"nobody", "startup", "feels", "launches", "milestones", "announcements", "success", "reality",
             "debugging", "failed", "uncertainty", "unanswered", "pressure", "exists", "glamorous", "showing",
             "mistakes", "keep", "going", "real", "execution", "resilience", "unreasonable", "belief", "founder",
             "zero", "forward", "hardest", "highlights", "every"}

SCENES = [
    # ---------------------------------------------------------------- 1. hook: 3 AM, alone
    Scene("vo_01.wav",
          "Nobody tells you what building a startup actually feels like.",
          [
              Shot("p3_01_3am_desk.png", cam=((0.6, 0.47, 1.75), (0.52, 0.5, 1.12))),
              Shot("p3_04_error_glasses.png", at="actually", cam=((0.5, 0.47, 1.12), (0.5, 0.45, 1.26)), tr="flash"),
          ],
          [
              Fx("title", at="nobody", text="NOBODY|TELLS YOU.", size=124, until="actually", pos=(0.5, 0.24)),
              Fx("title", at="feels", text="WHAT IT|FEELS LIKE.", size=110, dur=2.0, style="soft", pos=(0.5, 0.24), dt=-0.1),
          ]),
    # ---------------------------------------------------------------- 2. the highlight reel
    Scene("vo_02.wav",
          "Everyone sees the launches, the milestones, the announcements, and the success stories.",
          [
              Shot("p3_02_feed.png", cam=((0.5, 0.55, 1.0), (0.47, 0.6, 1.2)), tr="black"),
              Shot("p3_02_feed.png", at="milestones", cam=((0.4, 0.6, 1.85), (0.41, 0.6, 2.05)), shake=8),
              Shot("p3_02_feed.png", at="success", cam=((0.55, 0.26, 1.75), (0.55, 0.27, 1.9)), tr="whip"),
          ],
          [
              Fx("tag", at="launches", text="LAUNCHES", pos=(0.5, 0.5), color=AMBER, dur=4.2),
              Fx("tag", at="milestones", text="MILESTONES", pos=(0.5, 0.555), color=AMBER, dur=3.3),
              Fx("tag", at="announcements", text="ANNOUNCEMENTS", pos=(0.5, 0.61), color=AMBER, dur=2.3),
              Fx("tag", at="success", text="SUCCESS STORIES", pos=(0.5, 0.665), color=AMBER, dur=1.3),
          ],
          pre=0.35),
    # ---------------------------------------------------------------- 3. the stage vs backstage
    Scene("vo_03.wav",
          "But behind every startup is a different reality.",
          [
              Shot("p3_03_backstage.png", cam=((0.5, 0.26, 1.45), (0.55, 0.64, 1.45)), tr="fade"),
              Shot("p3_03_backstage.png", at="reality", cam=((0.57, 0.66, 2.05), (0.57, 0.66, 2.25)), tr="flash", shake=6),
          ],
          [
              Fx("title", at="different", text="A DIFFERENT|REALITY.", size=118, dur=2.2, pos=(0.5, 0.22)),
          ],
          pre=0.55),
    # ---------------------------------------------------------------- 4. the reality montage
    Scene("vo_04.wav",
          "The late nights debugging code. The failed experiments. The uncertainty. The unanswered questions. "
          "The pressure of building something people don't even know exists yet.",
          [
              Shot("p3_04_error_glasses.png", cam=((0.5, 0.45, 1.0), (0.44, 0.42, 1.2)), tr="glitch"),
              Shot("p3_05_failed.png", at="failed", cam=((0.5, 0.42, 1.0), (0.5, 0.36, 1.16)), tr="whip"),
              Shot("p3_01_3am_desk.png", at="uncertainty", cam=((0.6, 0.47, 2.25), (0.6, 0.47, 2.45))),
              Shot("p3_06_unanswered.png", at="unanswered", cam=((0.5, 0.48, 1.0), (0.5, 0.56, 1.16)), tr="whip"),
              Shot("p3_07_one_window.png", at="pressure", cam=((0.66, 0.8, 3.2), (0.5, 0.52, 1.0)), tr="black"),
          ],
          [
              Fx("tag", at="debugging", text="DEBUGGING AT 3 AM", pos=(0.5, 0.62), color=RED, until="failed"),
              Fx("tag", at="failed", text="FAILED EXPERIMENTS", pos=(0.5, 0.62), color=RED, until="uncertainty"),
              Fx("title", at="uncertainty", text="UNCERTAINTY.", size=112, until="unanswered", style="soft", pos=(0.5, 0.24)),
              Fx("tag", at="unanswered", text="NO REPLIES", pos=(0.5, 0.62), color=CYAN, until="pressure"),
              Fx("title", at="know", text="NOBODY KNOWS|IT EXISTS YET.", size=100, dur=2.1, style="soft", pos=(0.5, 0.22)),
          ],
          pre=0.5),
    # ---------------------------------------------------------------- 5. showing up anyway
    Scene("vo_05.wav",
          "Building a startup isn't always glamorous. Sometimes, it's just showing up every day, solving problems, "
          "learning from mistakes, and choosing to keep going.",
          [
              Shot("p3_02_feed.png", cam=((0.53, 0.3, 1.7), (0.5, 0.47, 1.12)), tr="fade"),
              Shot("p3_08_sunrise.png", at="showing", cam=((0.5, 0.5, 1.0), (0.55, 0.45, 1.15)), tr="flash"),
              Shot("p3_08_sunrise.png", at="solving", cam=((0.36, 0.82, 2.0), (0.39, 0.82, 2.2))),
              Shot("p3_05_failed.png", at="learning", cam=((0.5, 0.15, 1.95), (0.5, 0.16, 2.15)), tr="whip"),
              Shot("p3_08_sunrise.png", at="choosing", cam=((0.6, 0.42, 1.9), (0.6, 0.42, 2.2)), tr="whip"),
          ],
          [
              Fx("title", at="glamorous", text="NOT ALWAYS|GLAMOROUS.", size=108, until="showing", style="soft", pos=(0.5, 0.24), dt=-0.2),
              Fx("title", at="showing", text="SHOWING UP.|EVERY DAY.", size=112, until="solving", pos=(0.5, 0.22)),
              Fx("tag", at="solving", text="SOLVING PROBLEMS", pos=(0.5, 0.62), color=CYAN, until="learning"),
              Fx("tag", at="learning", text="LEARNING FROM MISTAKES", pos=(0.5, 0.62), color=AMBER, until="choosing"),
              Fx("tag", at="choosing", text="CHOOSING TO KEEP GOING", pos=(0.5, 0.62), color=CYAN, dur=2.6),
          ],
          pre=0.6),
    # ---------------------------------------------------------------- 6. what it takes
    Scene("vo_06.wav",
          "Because building something real takes more than an idea. It takes execution, resilience, and an "
          "unreasonable belief in what you're trying to create.",
          [
              Shot("p3_08_sunrise.png", cam=((0.44, 0.84, 1.75), (0.44, 0.8, 1.35)), tr="fade"),
              Shot("p3_01_3am_desk.png", at="execution", cam=((0.36, 0.55, 2.3), (0.39, 0.55, 2.5)), tr="whip", shake=7),
              Shot("p3_04_error_glasses.png", at="resilience", cam=((0.5, 0.48, 1.3), (0.5, 0.48, 1.45)), tr="flash", shake=9),
              Shot("p3_07_one_window.png", at="unreasonable", cam=((0.6, 0.66, 1.5), (0.66, 0.79, 2.8)), tr="black"),
          ],
          [
              Fx("title", at="more", text="MORE THAN|AN IDEA.", size=112, until="execution", style="soft", pos=(0.5, 0.24)),
              Fx("title", at="execution", text="EXECUTION.", size=130, until="resilience", pos=(0.5, 0.24)),
              Fx("title", at="resilience", text="RESILIENCE.", size=130, until="unreasonable", pos=(0.5, 0.24)),
              Fx("title", at="belief", text="UNREASONABLE|BELIEF.", size=118, dur=2.6, style="soft", pos=(0.5, 0.24), dt=-0.35),
          ],
          pre=0.5),
    # ---------------------------------------------------------------- 7. keep going
    Scene("vo_07.wav",
          "To every founder building something from zero: keep going. Your journey doesn't have to look impressive "
          "to everyone else. It just has to move forward.",
          [
              Shot("p3_07_one_window.png", cam=((0.66, 0.79, 2.8), (0.66, 0.8, 3.3))),
              Shot("p3_09_walk.png", at="keep", cam=((0.5, 0.5, 1.0), (0.5, 0.44, 1.14)), tr="flash"),
              Shot("p3_09_walk.png", at="impressive", cam=((0.5, 0.26, 2.0), (0.5, 0.27, 2.2))),
              Shot("p3_09_walk.png", at="move", cam=((0.5, 0.52, 1.05), (0.5, 0.4, 1.5)), tr="whip"),
          ],
          [
              Fx("tag", at="founder", text="BUILDING FROM ZERO", pos=(0.5, 0.62), color=AMBER, until="keep"),
              Fx("title", at="keep", text="KEEP GOING.", size=150, dur=2.3, pos=(0.5, 0.22)),
              Fx("title", at="move", text="JUST MOVE|FORWARD.", size=120, dur=2.6, pos=(0.5, 0.22), dt=-0.15),
          ],
          pre=0.6),
    # ---------------------------------------------------------------- 8. his question + callback
    Scene("vo_08.wav",
          "And I want to hear from you. What's the hardest part of building your startup that nobody really talks "
          "about? Let's talk about the reality of building, not just the highlights.",
          [
              Shot("p3_10_ask.png", cam=((0.5, 0.42, 1.0), (0.5, 0.3, 1.35)), tr="fade"),
              Shot("p3_10_ask.png", at="nobody", cam=((0.5, 0.41, 1.55), (0.5, 0.4, 1.68))),
              Shot("p3_03_backstage.png", at="let's", cam=((0.5, 0.26, 1.4), (0.55, 0.64, 1.4)), tr="fade"),
          ],
          [
              Fx("title", at="hardest", text="WHAT'S THE|HARDEST PART?", size=112, until="let's", pos=(0.5, 0.63), dt=-0.1),
              Fx("title", at="reality", text="THE REALITY.|NOT JUST THE|HIGHLIGHTS.", size=100, dur=3.2, style="soft",
                 pos=(0.5, 0.22)),
          ],
          pre=0.7),
]


def SOUND(ep):
    """Sound effects that are not tied to a transition or a title."""
    s2 = next(s for s in ep.scenes if s.vo == "vo_02.wav")
    s7 = next(s for s in ep.scenes if s.vo == "vo_07.wav")
    return [
        (0.15, "typing"),
        (s2.start - 0.25, "ping"),
        (ep.word_time("vo_02.wav", "milestones"), "ping"),
        (ep.word_time("vo_06.wav", "execution") + 0.1, "typing"),
        (ep.word_time("vo_07.wav", "keep") - 1.1, "riser"),
        (ep.total - END_CARD["dur"] + 0.3, "hit"),
    ]

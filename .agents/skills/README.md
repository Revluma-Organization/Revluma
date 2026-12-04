# Installed design skills — what each one is for

Installed 2026-12-04 under `.agents/skills/`. This note records **what each
skill actually says**, so design decisions in this repo can be traced to a
source instead of "because it looked better".

## Sources

| Skill | Upstream | Installed as |
| --- | --- | --- |
| UI/UX Pro Max | `nextlevelbuilder/ui-ux-pro-max-skill` | `ui-ux-pro-max/` (was already present; that repo is its origin) |
| SaaS UI Skills | `param087/saas-ui-skills` | `saas-ui-skills/` (15 skills) |
| Dashboard Design | `abdiraimov-otabek/dashboard-design-skill` | `dashboard-design/` (+ 14 references) |
| Frontend Design | `Junaid-PK/frontend-design-skill` | `frontend-design/` |
| Agentic Awesome Skills | `sickn33/agentic-awesome-skills` | `ckw-design/`, `design-it/` (+48 styles), `bento-ui/`, `ui-visual-validator/`, `ui-review/` |

The last repo ships 3,222 indexed skills (611 MB). Copying it wholesale is not
useful — the five extracted skills above are the design/frontend-relevant ones;
the rest is a catalogue of unrelated domains.

## The guidance that actually applies to Revluma

**`dashboard-design`** is the most directly relevant and the most opinionated.
Its rules that bind this codebase:

- *Wordless*: "names, numbers, units and one- or two-word baselines on the
  screen… every explanation lives in a tooltip. **Zero sentences outside
  tooltips and empty states.**"
- *First glance*: one question per screen, answered in 3 seconds; the eye must
  land on the problem, not on chrome.
- *Honesty first*: a number is the same everywhere, estimates are labelled, a
  tiny base never shouts.
- *Quiet*: "grey and one entity hue for healthy data; bright or warm colour only
  on what needs attention." Three intensities — pale for non-data, medium for
  data, bright for problems.
- *Density*: **14 px base text, 16 px icons**, weights regular/medium, semibold
  only for the page title or a headline number.
- *Numbers*: tabular figures, right-aligned; `—` for no data, never a fake `0`;
  compact but never rounded up.
- *Context*: every headline number answers "compared to what?" with one
  baseline — or shows `—`.
- *Never default to the same strip-chart-lists page for every brief*; eight
  named layouts exist (Classic strip, Control center, Status board, Monitor
  grid, Leaderboard, Map hero, Wall, List and detail).
- Its QA pass and "smell list" (page 86 of `references/qa.md`) are the review
  checklist used for this rebuild.

**`frontend-design`** supplies the editorial discipline: one primary intent per
screen, colour for meaning not decoration, "remove visual material before
adding more", and a table/list over cards for dense comparable records.

**`saas-ui-skills/dashboard-layout`** contributes the conventional KPI-strip +
chart + activity pattern and the reminder that every widget needs
loading/empty states. Its "bare numbers with no trend" pitfall is why the KPI
tiles carry a baseline word rather than a lone figure.

**`ckw-design`** adds a hard gate worth keeping: measure
`scrollWidth - clientWidth` at ~390 px and ~1024 px before calling any web UI
done. It also insists a design is not "done" until it has been rendered and
inspected.

**`design-it`** is a router over 48 named styles. Its `command-center-ui`
(mission-control, neon-on-black) and `data-dense-design` (Bloomberg terminal)
were considered and **rejected** for Revluma: black-and-neon and 12 px
terminal density both fight the calm, honest, light-first product direction.
`minimalism` + `dashboard-design` is the applicable pairing.

**`ui-visual-validator`** contributes the stance "assume the goal has NOT been
met until proven otherwise", and to judge visuals from pixels while judging
semantics from the DOM.

## How this repo applies them

See the Stage 8 addendum in `design-system/revluma/MASTER.md`.

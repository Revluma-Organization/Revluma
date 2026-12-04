# Design System Master File

> **LOGIC:** When building a specific page, first check `design-system/revluma/pages/[page-name].md`.
> If that file exists, its rules **override** this Master file.
> If not, strictly follow the rules below.

---

**Project:** Revluma
**Generated:** 2026-11-26 08:56:42 (ui-ux-pro-max `--design-system`)
**Reconciled:** 2026-11-26 — palette, typography, style, and page pattern replaced with
shipped Revluma brand truth. Spacing, shadows (extended), anti-patterns, and the
pre-delivery checklist are kept from the generator.

**Stage 1 (2026-11-26):** enterprise redesign spec reconciled in the glass-kept
direction per explicit user decision — see “Stage 1 Addendum” at the bottom.
No token values changed: every spec delta was measured and either adopted as a
forward rule or rejected on contrast/drift grounds (details below).

**Stage 2 (2026-11-26):** shell landed — sidebar 240/68px, workspace
`max-w-[1440px]`, Priorities/Signals as overview deep-link nav
(`?section=priority|signals`; anchors, not routes), section-aware breadcrumb.
Topbar kept functional-only: no date-range (no backend range support exists)
and no avatar move (already in the sidebar account menu).

**Stage 3a (2026-11-26):** workspace landed — compact header (greeting clamped
to 24.5px), KPI strip (Open issues / Actionable signals / Evidence coverage,
all verified counts, neutral context lines, zero trends), `lg:grid-cols-12`
workspace (8-col Today's Priorities + 4-col sticky rail, stacked below
`lg`), rail order business summary → live signals → store coverage via
reused components (`HealthIndicators` stacked, `RecentSignalsPanel` list,
`EvidenceFreshness`). Briefing + activity preserved below the grid. No card
rebuilds, no table work, no Rev changes (3b/4/5 untouched).

**Stage 3b (2026-11-26):** queue densification landed — finding cards rebuilt
as dense rows (rank `01`, severity chip, category, verbatim headline, two-line
explanation, key recorded metric, impact + confidence + detected timestamp,
trailing investigation action). Exactly one primary CTA (top item); the rest
quiet secondary. Backend order + tie-break display preserved; `?finding=`
deep-link, `#priority-finding` anchor, drawer, and row-click navigation
untouched. Rebuild also normalized the row to 150ms bare transitions and the
`rounded-xl` dense-surface rule.

**Stage 4 (2026-11-26):** Signals & Activity landed — new
`#signals-activity` section (after briefing, before the nested activity feed):
h2 + explanation + real `{findings} · {recorded}` counts; explorable signals
table over the shared queue (`selectQueueFindings`) with severity toggle tabs
(All / Critical & High / Medium / Low + counts), search (title, description,
category, source), verification select (Verified / Evidence-limited, no
lifecycle tabs — the model exposes none), category select (only when 2+
exist), sort (priority / severity / detected, stable), clear-filters, 6-row
client-side pages with honest remaining counts, empty + no-results states,
and `role=status` result counts. Columns: Signal / Severity / Category /
Verification / Evidence freshness / Detected / Inspect; Category→Detected
collapse below `md` with the essentials repeated in a mobile meta line
(display:none per breakpoint, so screen readers hear each value once).
Rows open the existing `FindingDetailsDrawer` (no new drawer; rank = backend
queue position, selected-row tint + focus return preserve position); Rev
handoff unchanged. `OperationalActivity` reused untouched inside the section,
so `?section=activity` and cursor pagination survive; `?section=signals` now
targets the section (rail `#recent-signals` kept). Pagination is client-side:
the only cursor endpoint (`business-activity`) paginates activity events, not
findings, so reusing it for the table would mix data — documented, honest.

**Brand sources:** shipped command-center contract (`tokens.ts`), severity system
(`findingDisplay.ts`), dashboard theme (`index.css`, Tailwind v3 config).
Generator defaults that conflicted (blue/amber palette, Fira typography,
Enterprise Gateway landing pattern) were deliberately discarded — see
“Reconciliation notes” at the bottom.

**Theme behavior (v1):** command-center surfaces are light-locked and
theme-invariant — token values are identical in every theme, so this migration
is a pure refactor with zero visual change. Dark-theme adaptation of
command-center is an explicit future slice, not part of v1.

---

## Global Rules

### Color Palette

Single source of truth: `palette` in
`Frontend/Dashboard/src/components/command-center/tokens.ts`.
Tailwind theme colors (`brand-*`, `ink-*`, …) are derived from it by import —
never duplicate a value.

| Role | Hex | Token |
|------|-----|-------|
| Brand (primary violet) | `#4438E8` | `brand` / `palette.brand.DEFAULT` |
| Brand strong (hover) | `#372CD1` | `brand-strong` |
| Brand deep | `#3525B8` | `brand-deep` |
| Brand deeper | `#1F06AC` | `brand-deeper` |
| Brand bright (gradient) | `#5146E5` | `palette.brand.bright` (TS only) |
| Brand band violet | `#2B13CF` | `brand-band` |
| Brand soft wash | `#F0EDFF` | `brand-soft` |
| Brand mist | `#EDEAFF` | `brand-mist` |
| Brand pale (skeleton bars) | `#E3E1FA` | `brand-pale` |
| Brand hairline | `#D8D7FA` | `brand-line` |
| Brand hairline strong | `#C9C7FA` | `brand-lineStrong` |
| Ink (primary text) | `#17191F` | `ink` |
| Ink soft (body) | `#343844` | `ink-soft` |
| Ink muted | `#707582` | `ink-muted` |
| Ink tertiary (eyebrows) | `#667085` | `ink-tertiary` |
| Ink steel | `#526071` | `ink-steel` |
| Ink faint | `#98A2B3` | `ink-faint` |
| Ink ghost (decorative glyphs) | `#D0D5DD` | `ink-ghost` |
| Hairline | `#E7E9EF` | `line` |
| Hairline soft | `#EEF0F4` | `line-soft` |
| Hairline strong | `#D9DCE5` | `line-strong` |
| Success | `#067647` | `success` |
| Success bright (dots) | `#12B76A` | `success-bright` |
| Success wash | `#ECFDF3` | `success-soft` |
| Success hairline | `#ABEFC6` | `success-line` |
| Danger | `#B42318` | `danger` |
| Danger strong (dots) | `#DC2626` | `danger-strong` |
| Danger deep | `#991B1B` | `danger-deep` |
| Danger deeper (hover) | `#7F1D1D` | `danger-deeper` |
| Danger limited-evidence | `#9C2B25` | `danger-limited` |
| Danger wash | `#FEF2F2` | `danger-soft` |
| Danger hairline | `#FECACA` | `danger-line` |
| Warning | `#92400E` | `warning` |
| Warning strong (dots) | `#D97706` | `warning-strong` |
| Warning wash | `#FFFBEB` | `warning-soft` |
| Warning hairline | `#FDE68A` | `warning-line` |
| Warning hairline strong | `#F5D68B` | `warning-lineStrong` |
| Info | `#2B59C3` | `info` |
| Info bright (links) | `#4777F5` | `info-bright` |
| Info wash | `#EDF4FF` | `info-soft` |
| Info hairline | `#D6E4FF` | `info-line` |
| Band ink (deep violet-black) | `#17152F` | `palette.band.bg` / `scrim` overlay |
| Band text | `#EDEAFF` | `band` |
| Band body | `#D9D4EC` | `band-body` |
| Band faint | `#A9A3C7` | `band-faint` |
| Band accent | `#C9C2FF` | `band-accent` |
| Workspace surface | `#F4F5F8` | `workspace` |
| Subtle surface | `#F8F9FB` | `subtle` |
| Cool wash | `#F4F6FA` | `wash` |
| Lavender veil | `#F5F7FF` | `veil` |
| Skeleton block | `#EEF0F6` | `skeleton` |
| Connected-state green | `#5E8E3E` | `connected` |

**Severity ramp** (full `{ base, deep, softBg, border }` meta in
`palette.severity`; class utilities expose the bases only):

| Severity | Base | Deep | Soft wash | Hairline |
|----------|------|------|-----------|----------|
| Critical | `#E5484D` | `#A12A22` | `#FFF5F4` | `#F3C7C3` |
| High | `#F07832` | `#9A4A12` | `#FFF6F0` | `#F5D3B8` |
| Medium | `#E5A126` | `#925B13` | `#FFFDF4` | `#F2DDB8` |
| Low | `#6475E8` | `#39449F` | `#F4F6FF` | `#D8D7FA` |

Class utilities: `severity-critical`, `severity-high`, `severity-medium`, `severity-low`.

**Reserved one-offs** (exact values, own the semantic — do not merge):
`deck-ghost #B4B2C0`, `deck` tier glyphs `#D9383E` / `#B47409`, deck muted
glyph `#A5A3B2`, deck empty dot `#C9C8D4`, signal stale `#DC6803`, signal
failed `#D92D20`, scrim `#17152F` (aliases `band.bg`).

**Hard rules:**
- No raw hex in command-center components — `palette`, theme utilities
  (`bg-brand`, `text-ink-muted`, …), stock Tailwind colors (`text-slate-500`),
  or the `white` / `transparent` keywords only. Enforced by
  `tokens.test.ts` (fails the suite on any raw hex outside `tokens.ts`).
- Alpha-composited `rgba()` derivatives of palette colors (mesh washes,
  glows) stay inline at the usage site — they are transparent variants, not
  new colors.
- Text colors merge only when visually indistinguishable (ΔE ≲ 1) AND the
  pair never renders in the same component — see Normalization log. Text
  hierarchy is never flattened.

### Typography

- **Body/UI:** Instrument Sans (`font-sans`: `"Instrument Sans", system-ui, sans-serif`)
- **Serif accents:** Instrument Serif (`font-serif`)
- **Display:** DM Sans (`font-display`, tracking `-0.035em`)
- **Mono (IDs, timestamps, numerals):** system `font-mono` stack, `tabular-nums` for figures
- Base `html` font-size `14px`; antialiased.

```css
@import url('https://fonts.googleapis.com/css2?family=Instrument+Sans:ital,wght@0,400;0,500;0,600;0,700;1,400&family=Instrument+Serif:ital@0;1&family=DM+Sans:wght@700;800;900&display=swap');
```

### Spacing Variables

| Token | Value | Usage |
|-------|-------|-------|
| `--space-xs` | `4px` / `0.25rem` | Tight gaps |
| `--space-sm` | `8px` / `0.5rem` | Icon gaps, inline spacing |
| `--space-md` | `16px` / `1rem` | Standard padding |
| `--space-lg` | `24px` / `1.5rem` | Section padding |
| `--space-xl` | `32px` / `2rem` | Large gaps |
| `--space-2xl` | `48px` / `3rem` | Section margins |
| `--space-3xl` | `64px` / `4rem` | Hero padding |

(Identical to the Tailwind default scale — use stock spacing utilities.)

### Shadow Depths

Generator depths kept, plus the shipped glass elevations:

| Level | Value | Usage |
|-------|-------|-------|
| `--shadow-sm` | `0 1px 2px rgba(0,0,0,0.05)` | Subtle lift |
| `--shadow-md` | `0 4px 6px rgba(0,0,0,0.1)` | Cards, buttons |
| `--shadow-lg` | `0 10px 15px rgba(0,0,0,0.1)` | Modals, dropdowns |
| `--shadow-xl` | `0 20px 25px rgba(0,0,0,0.15)` | Hero images, featured cards |
| `--shadow-glass` | `0 4px 24px -6px rgba(15,23,42,0.08), 0 1px 3px rgba(15,23,42,0.04), inset 0 1px 1px rgba(255,255,255,0.95)` | Frosted cards, heroes, panes |
| `--shadow-glass-sm` | `inset 0 1px 1px rgba(255,255,255,0.9), 0 2px 10px -3px rgba(15,23,42,0.06)` | Tiles, chips, bento cells |
| `--shadow-cta` | `0 6px 18px -4px rgba(31,6,172,0.5), inset 0 1px 0 rgba(255,255,255,0.25)` | Primary gradient CTA |

### Glass Effects

- Frosted fills: `bg-white/70`–`/85` + `backdrop-blur-xl` (shells), `-md` (tiles/chips)
- Frosted hairlines: `border-white/60`
- Mesh washes: violet `rgba(68,56,232,α)` + teal `rgba(20,184,166,α)` radials over white
- Inset highlight on every glass surface (see `--shadow-glass*`)
- Radii: cards `rounded-2xl`, tiles `rounded-xl`, chips `rounded-full`, CTAs `rounded-[10px]`–`rounded-xl`
- Motion: expo-out entrances (`[0.16,1,0.3,1]`, ≤0.5s, staggered ≤70ms), 200ms
  hover transitions, full `prefers-reduced-motion` support (see global CSS + `MotionConfig`)

---

## Component Specs

### Buttons

```css
/* Primary CTA — deep-violet gradient, white text */
.btn-primary {
  background: linear-gradient(135deg, #5146E5 0%, #3525B8 55%, #1F06AC 100%);
  color: white;
  box-shadow: var(--shadow-cta);
  border-radius: 10px;
  font-weight: 600;
  transition: filter 200ms ease, brightness 200ms ease;
  cursor: pointer;
}
.btn-primary:hover { filter: brightness(1.1); }

/* Secondary — frosted hairline button */
.btn-secondary {
  background: rgba(255, 255, 255, 0.8);
  color: #17191F;
  border: 1px solid #E7E9EF;
  border-radius: 10px;
  font-weight: 600;
  transition: background-color 200ms ease;
  cursor: pointer;
}
.btn-secondary:hover { background: #F4F5F8; }
```

### Cards

```css
/* Glass bento card */
.card {
  background: rgba(255, 255, 255, 0.85);
  backdrop-filter: blur(24px);
  border: 1px solid rgba(255, 255, 255, 0.6);
  border-radius: 16px;
  box-shadow: var(--shadow-glass);
  cursor: pointer;
}
```

### Inputs

```css
.input {
  padding: 12px 16px;
  border: 1px solid #E7E9EF;
  border-radius: 8px;
  font-size: 16px;
  transition: border-color 200ms ease;
}
.input:focus {
  border-color: #4438E8;
  outline: none;
  box-shadow: 0 0 0 3px rgba(68, 56, 232, 0.2);
}
```

### Overlays / Drawers

```css
.drawer-overlay {
  background: rgba(23, 21, 47, 0.45); /* scrim #17152F at 45% */
  backdrop-filter: blur(2px);
}
.drawer {
  background: rgba(255, 255, 255, 0.85);
  backdrop-filter: blur(32px);
  border-left: 1px solid rgba(255, 255, 255, 0.6);
  box-shadow: 0 0 60px -12px rgba(31, 6, 172, 0.25);
}
```

---

## Style Guidelines

**Style:** Glassmorphic Data-Dense Dashboard

**Keywords:** frosted bento cards, mesh gradient washes, KPI tiles, data tables,
ranked finding queues, minimal padding, grid layout, space-efficient, maximum
data visibility

**Best For:** operational commerce intelligence — verified findings ranked by
urgency, evidence provenance, merchant next steps

**Key Effects:** metric value tweens on change, staggered card entrances, hover
edge-light + lift, row highlighting on hover, smooth filter animations, glass
skeleton shimmer while loading

### Page Pattern

**Pattern Name:** Operational Dashboard

- **Hierarchy:** Welcome + workspace status → Top priorities (ranked findings) →
  Operational briefing → Supporting intelligence (signals, coverage) → Activity
- **Conversion Strategy:** every finding carries a verbatim title, recorded
  evidence, and exactly one Rev handoff (investigate route). No dead ends.
- **CTA Placement:** primary finding action (`Ask Rev about this`) + secondary
  (`Investigate with Rev` / backend label) per card; `Ask Rev about this
  finding` sticky in the details drawer.
- **Section Order:** Header (identity + status pills) > Severity filter >
  Detected issues queue > Recent signals > Coverage & provenance

---

## Anti-Patterns (Do NOT Use)

- ❌ Ornate design
- ❌ No filtering
- ❌ Raw hex / hardcoded colors in components (use `palette` + theme utilities)
- ❌ Duplicate token values (single source: `palette`)

### Additional Forbidden Patterns

- ❌ **Emojis as icons** — Use SVG icons (Heroicons, Lucide, Simple Icons)
- ❌ **Missing cursor:pointer** — All clickable elements must have cursor:pointer
- ❌ **Layout-shifting hovers** — Avoid scale transforms that shift layout
- ❌ **Low contrast text** — Maintain 4.5:1 minimum contrast ratio
- ❌ **Instant state changes** — Always use transitions (150-300ms)
- ❌ **Invisible focus states** — Focus states must be visible for a11y

---

## Pre-Delivery Checklist

Before delivering any UI code, verify:

- [ ] No emojis used as icons (use SVG instead)
- [ ] All icons from consistent icon set (Heroicons/Lucide)
- [ ] `cursor-pointer` on all clickable elements
- [ ] Hover states with smooth transitions (150-300ms)
- [ ] Light mode: text contrast 4.5:1 minimum
- [ ] Focus states visible for keyboard navigation
- [ ] `prefers-reduced-motion` respected
- [ ] Responsive: 375px, 768px, 1024px, 1440px
- [ ] No content hidden behind fixed navbars
- [ ] No horizontal scroll on mobile
- [ ] `tokens.test.ts` passes (no raw hex, palette↔class sync, severity pins)

---

## Implementation Map

```
MASTER.md (this file — human source of truth)
  └─ palette ─── Frontend/Dashboard/src/components/command-center/tokens.ts
       ├─ Tailwind theme colors (tailwind.config.ts imports palette)
       │    └─ bg-brand, text-ink-muted, border-line-soft, … (class utilities)
       ├─ cc / shell pattern entries (literal class strings — pinned by tests)
       ├─ findingDisplay.ts severity meta (reads palette.severity)
       └─ inline styles / gradients (palette.gradient.cta | .band | .orb)
```

`cc` / `shell` class strings embed literal values (Tailwind's scanner and the
test suite both require literal class names). `tokens.test.ts` asserts every
tested `cc` / `shell` string contains its palette value, so the two spellings
cannot drift.

## Normalization Log (v1 migration)

Each line: discarded value → canonical token. All merges are decorative
surfaces/hairlines or indistinguishable dupes (ΔE ≲ 2); no text hierarchy,
brand, status, severity, or focus color was flattened. Text merges additionally
required: the pair never renders in the same component.

**Surfaces → canonical:**
`#FAFBFD`/`#FCFCFD` → `subtle #F8F9FB` · `#F4F5FA` → `wash #F4F6FA` ·
`#F0F2F5`/`#F2F4F7` → `wash` · `#F4F3FE`/`#F8F8FE`/`#F7F8FF`/`#F5F7FF` → `veil #F5F7FF`
(canonical) · `#FFFAEB` → `warning-soft` · `#FEF3F2`/`#FFF8F7` → `danger-soft` ·
`#FFF9F9` → `danger-soft` · `#FFFDF7` → `warning-soft` · `#EFEEF5` → `wash` ·
`#ECEBF3` → `skeleton` (skeleton block; deck orb keeps it inside the gradient)

**Hairlines → canonical:**
`#E4E6F0`/`#E8ECF3`/`#E6E8F0`(chip)/`#DCE0EB`/`#E6E5EE` → `line-soft #EEF0F4` ·
`#E6E8F0`(card)/`#E2E4EC` → `line #E7E9EF` · `#D4D3FA`/`#C7D2FE`/`#EAE8F2`/`#CFCBF4` →
`brand-line #D8D7FA` · `#F0B8B2`/`#FECDCA` → `danger-line` · `#FEDF89` → `warning-line` ·
`#BBF7D0` → `success-line`

**Lavender washes → canonical:**
`#EEF0FF`/`#EEF2FF`/`#E6E2FF`/`#E4E3FA`/`#EEEBFF` → `brand-mist #EDEAFF`

**Text (indistinguishable, never co-rendered):**
`#475467`/`#475069` → `slate-600` · `#101828` → `slate-900` (unifies card + drawer
titles) · `#172033` → `ink` · `#344054` → `ink-soft` · `#525866` → `ink-steel` ·
`#5C6270`/`#4B5563` → `gray-600` (contrast improves) · `#166534` → `success` ·
`#93470E` → `warning` · `#B54708` → `warning` (deliberate: warning icon matches
warning text) · `#6E6C7A` → `ink-muted` · `#9A98A8` → `ink-faint` ·
`#5E8E3E` kept exact as `connected` (deliberate calm-connected semantic)

**Near-stock → stock utilities (value-identical or ΔE ≲ 2):**
`#0F172A`→`slate-900` · `#1E293B`→`slate-800` · `#334155`→`slate-700` ·
`#64748B`→`slate-500` · `#94A3B8`→`slate-400` · `#F1F5F9`→`slate-100` ·
`#F8FAFC`→`slate-50` · `#E2E8F0`/`#DFE4EC`→`slate-200` · `#CFD6E2`→`slate-300` ·
`#E5E9F0`/`#E7EBF2`→`slate-200` · `#0C0A1D`→`ink` · `#D99116`→`warning-strong`
(deck medium dot) · `#F79009`→`warning-strong` · `#F04438`→`danger-strong` ·
`#DC6803` kept as `signal.stale`, `#D92D20` as `signal.failed` (legend colors)

---

## Reconciliation Notes

What the generator produced vs. what Revluma ships:

| Generator output | Verdict | Revluma truth |
|---|---|---|
| Primary `#1E40AF`, accent `#D97706` | ❌ replaced | Violet ramp `#4438E8 → #1F06AC`, teal verification |
| Fira Code headings + Fira Sans | ❌ replaced | Instrument Sans / Serif + DM Sans display |
| “Enterprise Gateway” landing pattern | ❌ replaced | Operational Dashboard pattern |
| Spacing scale 4–64px | ✅ kept | Matches Tailwind default scale |
| Shadow depths sm–xl | ✅ kept + extended | Plus `--shadow-glass*` elevations |
| Component specs (generic) | ❌ rewritten | Brand buttons, glass cards, drawer overlay |
| Anti-patterns + checklist | ✅ kept + extended | Plus token-sync checklist item |

Per the skill's own query contract, generated guidance was verified against
the product before use; repository rules and shipped brand take precedence
over dataset defaults.

---

## Stage 1 Addendum — Enterprise Redesign Reconcile

**Direction (user decision, 2026-11-26): glass-kept enterprise.** The redesign
spec's layout, density, and information-architecture rules are adopted; its
call to remove decorative gradients is explicitly overridden — the shipped
glass-bento identity (frosted shells, restrained mesh washes, inset
highlights) stays. Accent discipline still applies: violet `#4438E8` only for
the primary action per context, active navigation, selected controls, and
keyboard focus. No new glowing edges, gradient borders, or purple floods.

**Tests (user decision, 2026-11-26): rewrite authorized.** Later stages may
restructure IA, rename headings, and rewrite affected assertions to the new
contracts. Honesty/state/a11y assertions (no fabricated data, loading/error/
empty behavior, focus, reduced-motion, token-sync guards) stay and extend to
new components.

### Spec token verdicts (all measured, none assumed)

| Spec proposal | Verdict | Master truth + basis |
|---|---|---|
| Canvas `#F8FAFC`, border `#E2E8F0` | ❌ kept shipped | `workspace #F4F5F8`, `line #E7E9EF` — RGB distance 5–8/441, imperceptible; adopting = churn + pin invalidation for zero gain |
| Ink `#0F172A`, muted `#64748B` | ❌ kept shipped | `ink #17191F` (17.57:1), `ink-muted #707582` (4.61:1) — close cousins, both pass; spec values already exist in-system as `slate-900` / `slate-500` stock utilities |
| Critical `#DC2626`, success `#15803D` | ❌ kept shipped | `danger #B42318` (6.57:1), `success #067647` (5.69:1) — higher contrast than spec's 4.83 / 5.02 |
| High `#C65D24`, medium `#B7791F` | ❌ rejected (a11y) | 4.21:1 and 3.64:1 on white — **fail** 4.5:1 as text. Shipped severity ramp stays |
| Accent `#4438E8` | ✅ already canonical | `brand` — both systems agree |
| Type scale 22–26 / 15–17 / 14–16 / 13–14 / 12–13 / 10–11 / KPI 24–28 | ✅ adopted as forward rules | Root is 14px: page `1.75rem` (24.5px) ✓, section `1.0625rem+` (≥15px), body `text-sm` ✓, meta `text-xs` ✓, eyebrows 10.5–11px ✓. New card headings 14–16px; existing 12px card titles migrate when rebuilt |
| Card radius 10–12, input 7–9 | ✅ bridged | Glass bento cards keep `rounded-2xl`; **new dense surfaces** (queue rows, table shell, KPI cards) use `rounded-xl` (12px); inputs `rounded-lg` (8px at 14px root ≈ spec) |
| 1px hairlines, padding 16–20, gaps 16–20 | ✅ already true | `line*` hairlines, `px-5/py-4` rhythms, `gap-3.5–5` grids |
| Transitions 150ms | ✅ adopted (bare `transition-*` = 150ms) | Existing `duration-200` usages flagged for normalization in later stages, not this one |
| Tabular numerals for metrics | ✅ already true | `tabular-nums` on all figures; extends to KPI + table |

### Forward IA rules (Stages 3–4 build these; data-honest)

- **KPI strip:** exactly the three spec cards (Open issues, Actionable
  signals, Evidence coverage) — all derivable today (finding counts, signal
  evaluation summary, resource availability). Trend comparisons and
  sparklines render **only** with real series; the model has none, so v1
  ships neutral slots (period label + coverage note), never fabricated
  charts. No revenue/conversion/recovery/traffic inventions, ever.
- **Workspace grid:** `lg:grid-cols-12`, 8-col priorities + 4-col sticky rail,
  `max-w-[1440px]` (up from 1400), stacked below `lg`. Rail sticky without
  nested scroll traps.
- **Priority queue:** rank `01`, severity chip, category, verbatim headline,
  two-line explanation, key recorded metric, impact + confidence + detected
  timestamp, investigation action. **One** primary CTA (top item only);
  the rest quiet secondary. Backend rank order + tie-break preserved; the
  `?finding=` deep-link and `#priority-finding` anchor survive.
- **Secondary rail:** business-health summary (no invented health score),
  live signals (capped list + “explore all”), store coverage matrix with
  honest per-domain states (available / syncing / stale / unavailable /
  permission-required / not-connected) from resource availability +
  freshness — never “available” from connection alone.
- **Signals table:** tabs adapted to the data model — severity/type-based
  (All / Critical & High / …), **no Open/Investigating/Resolved tabs**:
  findings expose no lifecycle status and inventing one is forbidden. 6–8
  rows, search + filter + sort + cursor pagination (reuse the activity
  pagination contract), compact columns, rows open the existing
  `FindingDetailsDrawer` (no new drawer), position preserved on close.
- **Rev handoff:** unchanged mechanics — finding routes via
  `investigationRoute`, store context + conversation continuity preserved;
  Rev keeps the verified-fact / hypothesis / unknown separation.

### Explicitly out of Stage 1

- Zero component, layout, or token-value changes (this addendum is docs-only).
- ✅ Sidebar/topbar alignment, Priorities/Signals destinations → Stage 2 (landed 2026-11-26; see header note).
- Dark-theme adaptation of command-center → still deferred (v1 light-locked).
- `duration-200` → 150ms normalization → with each component's rebuild.

---

## Stage 5 Addendum — Command Surface (2026-12-03)

**Direction (user feedback):** the overview read as "a bunch of text inside
cards." Stage 5 removes card-on-card repetition and gives the page one clear
focal hierarchy while keeping every data contract and honesty rule intact.

**What changed:**

- **Command summary band:** the three standalone KPI cards now sit inside one
  dark brand-gradient surface (`palette.gradient.band`). Each KPI keeps its
  verified value and link, and gains a real visual encoding: severity-mix bar
  for the priority queue, evaluated-signal progress, and available-source
  progress. No percentages, trends, scores, or comparisons were invented —
  the strip's no-trend contract is unchanged and still tested.
- **Priorities on the canvas:** the glass hero wrapper is gone. Section
  identity (eyebrow + DM Sans heading + live status chips) sits directly on
  the workspace background. The three severity cards became one compact
  distribution-and-filter bar; the queue is one surface with hairline rows.
  The primary finding is marked by a brand accent rail instead of another
  nested card.
- **Consolidated rails:** the workspace rail (supporting intelligence, recent
  signals, data readiness) and the briefing rail (evidence coverage, data
  health) are each one bordered surface with divided sections instead of
  three/two separate cards. Explanatory copy moved behind progressive
  disclosure (`How to read these indicators`, `Metric & coverage`).
- **Briefing identity:** the operational briefing header is a dark brand band
  with the narrative on white below, giving the page a second deliberate
  focal point without recoloring the content.
- **Typography:** DM Sans display is used for the greeting, section titles,
  and KPI numerals; Instrument Sans remains body/UI.

**Unchanged:** data contracts, finding order, severity semantics, Rev
handoffs, deep links, empty/loading/error honesty, reduced-motion behavior,
and the token source of truth. `tokens.test.ts` still forbids raw hex outside
`tokens.ts`; new surfaces use palette utilities, `white` alpha, and CSS-variable
gradients only.

## Stage 6 Addendum — Operational Intelligence Rebuild (2026-12-03)

**Direction (user feedback):** build the Command Center to the supplied design
export ("Revluma — Operational Intelligence Dashboard", Drive desktop + mobile
HTML) rather than restyling the existing card stack. The export is the visual
reference; the shipped data contracts decide what may be drawn.

**Source of truth for visuals:** `design-assets/desktop-code.html` and
`design-assets/mobile-code.html`. Both ship a
Material 3-style role table. Those roles are now the *second* token layer in
`command-center/tokens.ts` (`design.light` / `design.dark`), emitted as `--dc-*`
CSS variables and exposed as `dc-*` Tailwind utilities, so one class themes
itself in light and dark. The Revluma `palette` layer is unchanged and still
owns the brand CTA ramp and semantic status colours.

**Adopted 1:1 from the export:**

- Role set: primary `#2A14B4` / on-primary-container `#C1BEFF`; surface
  `#FCF8FF` / `#13121B`; surface-lowest `#FFFFFF` / `#0E0D15`; on-surface
  `#1B1B23` / `#E4E1ED`; outline-variant `#C7C4D7` / `#464554`. Cards sit on
  `surface-lowest` inside the `surface` canvas; dividers are `outline-variant`.
- Page canvas `1360px` (inside the 1440px workspace shell) with a 12-column
  grid: 8-column working column, 4-column sticky rail.
- Mono for ranks, counts, resource ids and store domains — Source Code Pro is
  added to the font import and mapped to `fontFamily.mono`.
- 24px section rhythm (`space-y-6`), 12px card radius, hairline dividers
  instead of nested cards, uppercase 11px labels, 36px controls.

**Composition (desktop):**

1. Welcome header (greeting, supporting line, connected-store strip, sync
   timestamp, Refresh).
2. Four-card KPI strip: Open issues, Actionable signals, Evidence coverage,
   Data posture.
3. 12-column workspace: left 8 columns = "Order & signal velocity" chart +
   "Today's Priorities" queue; right 4 columns = sticky rail with Operational
   briefing → Recent signals → Evidence & data coverage → Data readiness →
   Recent sync activity.
4. Signals & Activity, then Operational activity, full width.

**Data-honest substitutions (the export shows things the backend does not
have — these are the replacements, not omissions):**

| Export element | Backend reality | Shipped substitute |
| --- | --- | --- |
| Store health 68/100 + sparkline | no score, no series | Open-issues count with severity mix |
| Per-day revenue/order series | only window totals | Cumulative step chart from window totals, labelled as reconstructed |
| Signals "trend vs previous period" | no signal comparison | Evaluated/pending counts for the reporting window |
| Custom-domain metric | not in contract | Store domain shown as identity, not a metric |

No percentage-change chips, scores, sparklines, or "vs previous period"
comparatives are drawn on this page; the KPI strip's no-trend contract is
still asserted by `KpiStrip.test.tsx`.

**Unchanged:** data contracts, finding order and tiebreak semantics, severity
semantics, Rev handoffs (`Ask Rev about this`, `View full details`, `Inspect`),
deep-link ids (`priority-finding`, `signals-activity`,
`operational-briefing-heading`, `operational-activity-heading`,
`evidence-heading`, `business-health-heading`), empty/loading/error honesty,
reduced-motion behaviour, and the raw-hex ban outside `tokens.ts`.

## Stage 7 Addendum — Operational Overview (2026-12-04)

**Reference screenshots:** `docs/design/operational-overview-1.png` (header,
health & pulse, leak breakdown, queue header), `-2.png` (queue rows), `-3.png`
(evidence coverage, sync telemetry). These are the source of truth for this
stage's visuals.

**Direction (user feedback):** build the page to the supplied screenshots —
"use the UI UX pro max skill… make it look like the design I've showed you,
but don't make any changes to the sidebar, else there's something you're
adding." The sidebar and top bar are untouched; only the overview page and its
own sub-components changed.

**Composition now shipped:**

1. **Page header** — `Operational overview` (display, level 1), a greeting +
   triage sentence, `N / M sources verified` and `Snapshot · 4m ago` pills, the
   real Refresh control, and a mono `Last synchronized:` / store-domain line.
   The previous standalone welcome block is folded in here (one greeting, one
   store strip, one refresh — no duplication).
2. **Store health & order pulse** (8 cols) — score/100 with a basis chip, a
   cumulative step chart of open findings across the reporting window, and an
   `Active signals` / `Live orders` legend.
3. **Leak & risk breakdown** (4 cols) — the design's `N actionable of M signals`
   headline, a proportional stacked bar by category, and one row per category.
4. **Priority queue** (full width) — `#  FINDING  CATEGORY  SEVERITY  DETECTED
   ACTIONS` table on desktop; the same row as a card below `lg`. Rows carry
   rank, title, impact + confidence, category, severity pill, detected age, and
   `Inspect` (evidence drawer) + `Ask Rev` (Rev Intelligence) actions.
5. **Evidence coverage + Sync telemetry** (6/6) — per-resource coverage tiles
   with real synchronization recency, and recorded sync events with their true
   lifecycle status.
6. **Briefing digest** (12-col, two panes) — operational briefing + recent
   signals beside supporting intelligence + data readiness + sync activity.
7. **Signals & Activity** and **Operational activity** below, unchanged.

**The one derived number: store health.** The design leads with `68/100` and a
`-12 pts vs prior 14d` delta. The backend has no health score and retains no
prior snapshots, so the score is *derived and published* rather than implied
(`src/lib/storeHealth.ts`):

```
openPenalty     = Σ severity weight (critical 20, high 12, medium 6, low 2), capped at 60
coveragePenalty = round((1 − evaluated / total) × 20)
stalePenalty    = 10 when the snapshot reports itself stale
score           = clamp(100 − openPenalty − coveragePenalty − stalePenalty, 0, 100)
```

Findings with `insufficient_evidence` / `unable_to_determine` confidence, or an
invalidated lifecycle, are excluded — the same gate the backend uses to certify
a finding. The full arithmetic is rendered in the card's
`How this score is calculated` disclosure, and the card states explicitly that
no period delta is shown because earlier snapshots are not retained. With no
evaluation and no findings the card renders `Health cannot be scored yet`
instead of a defaulted 0 or 100.

**Substitutions (design element → recorded data):**

| Design shows | Contract reality | Shipped |
| --- | --- | --- |
| `-12 pts vs prior 14d` | no snapshot history | basis chip ("Attention · 3 open findings · 5/5 signals evaluated") |
| `60%` corner badge | no risk ratio | `N% evaluated` — share of signal categories evaluated |
| `1/19 out of stock`, `subdomain active` | detail lives in the description | observation amount + label + `7d window` + confidence |
| `abandoned_checkouts 200 OK` | no HTTP status in payload | recorded sync event status: `OK` / `DEGRADED` / `FAILED` |
| 4 fixed evidence domains | real capability list | one tile per `evidence.resources` entry |

**Removed:** `KpiStrip` (replaced by the health/leak panels) and the old
`TopPrioritiesSection` card layout. `TopPrioritiesSection` survives as a thin
adapter over `PriorityQueueCard` so existing imports and design tests keep
working.

**Kept from earlier stages:** every data contract, finding order and tiebreak
semantics, severity semantics, empty/loading/error honesty, the no-trend /
no-percentage KPI rules, the raw-hex ban outside `tokens.ts`, and all deep-link
ids (`priority-finding`, `signals-activity`, `operational-briefing-heading`,
`operational-activity-heading`, `evidence-heading`, `business-health-heading`).
The section heading keeps the `Today's Priorities` name so deep links and the
section map are unaffected; the card title is passed in as `title`.

**Accessibility:** exactly one `h1`; one heading per finding (the desktop cell
uses text, the mobile card its own `h3`); the evidence-coverage card took a
distinct `aria-labelledby` id after axe flagged a duplicate landmark name.

---

# Stage 8 — Status board rebuild (installed design skills)

Five external design-skill repos were installed under `.agents/skills/` (see
that folder's `README.md` for what each one actually says). The overview page
was then rebuilt against two of the skill's **named layouts** rather than the
previous freehand grid.

## Layout choice (stated, as the skill requires)

`dashboard-design/references/layout-ideas.md` asks for two named layouts with a
one-line reason. The screen's question is *"is anything broken right now, and
since when?"* — it is a monitoring surface, and the skill records the classic
KPI strip's failure mode as *"monitoring — problems hide in the lists"*.

| Pick | Why |
| --- | --- |
| **Status board** (#3) | The page's first job is a state verdict plus a "since when", which is the status board's element 1 and its whole ordering. |
| **List and detail** (#8) | The queue is an inbox: a dense list on the left, its derived detail (severity/category mix, source freshness) on the right, and on a phone the list is the screen. |

Rejected: `design-it`'s `command-center-ui` (neon on pure black) and
`data-dense-design` (12 px terminal density) both fight the calm, honest,
light-first direction and the skill's own 14 px density floor.

## Resulting composition

```
title (eyebrow = store)                         [readiness] [snapshot] [refresh]
status banner   ● state · detail · Synced <t>                       [Review]
KPI strip       [open issues][live orders][coverage][evaluation][health]
                └─ selected tile drives the pulse panel
[ Today's Priorities  (8 cols, the only elevated surface) ][ pulse (4) ][ freshness ]
Briefing & evidence      disclosure, OPEN by default
Signals & recorded activity   always visible
Sync telemetry           disclosure, closed by default
```

## Rules applied, by source

- **One elevation.** `pulse.raised` is used on the queue only. Everything else
  is `pulse.flat` (border, no shadow) or a `pulse.band`. The Stage 7 page had
  eleven equal-weight bordered cards; the skill's salience test fails that shape
  because the eye has nowhere to land.
- **Wordless.** Baselines are one or two words. Every explanation that used to
  sit under a number now lives in that tile's `title` tooltip, which doubles as
  its `aria-describedby`.
- **No repeated numbers.** The KPI tile carries coverage as a count; the rail
  card was renamed **Source freshness** and carries per-source recency. Its
  ratio pill ("1 / 1 verified") is kept as a *ratio* — the existing test that
  forbids a percentage here still passes.
- **Quiet.** Colour appears only for problems: the banner's ground is tinted
  only when the state is not healthy, and the pulse bars are tinted by severity.
  A calm store is white with one green dot.
- **Encoding ladder.** The pulse panel uses length-encoded bars, not a line:
  the data is sparse finding events, and the skill notes lines through zeros
  read as zigzags. No radial gauges, no donut.
- **Selection** is a soft tinted fill plus a faint inset ring (`pulse.selected`),
  never an underline or a left edge.
- **Honesty preserved and extended.** The status banner states its precedence in
  code and in tests: stale → blocked sources → high/critical findings → medium
  findings → partial coverage → "No issues found". "Not evaluated" is its own
  state and never renders as healthy. Freshness is "Sync time not recorded"
  when the timestamp is missing, never "just now".
- **Health score kept.** The Stage 7 documented 0–100 composite survives as a
  KPI tile; its full formula is the tile's tooltip (`healthFormulaLines`), which
  satisfies "show the formula on demand" without spending page space. No delta
  is invented.
- **Overflow gate** (`ckw-design`): `Overview.overflow.test.tsx` asserts the
  page clips and every table has a clipping ancestor at 320→1440 px.

## Bugs found by doing this

- `OverviewTitleRow` hard-coded **"Good evening"** for every hour of the day.
  Now derived (`greetingFor`).
- Dropping the old header silently removed the **"No store connected"** state.
  Restored as the page eyebrow.
- Collapsing panels initially hid **stale**, **partial** and **"system, not a
  merchant action"** labels behind clicks. The briefing disclosure therefore
  defaults open, the activity band is always visible, and stale data is promoted
  into the status banner.

## Removed / migrated

`StoreHealthPulse` and `LeakRiskBreakdown` are no longer composed by
`Overview` (their components remain for other imports). Tests that pinned the
Stage 6 eleven-panel composition now pin the Stage 8 bands: `Overview.test.tsx`,
`Overview.workspace.test.tsx`, `Overview.viewport.test.tsx`,
`Overview.runtime.test.tsx`, `CommandCenterHybridRedesign.test.tsx`. New
behaviour is covered in `statusBoard.test.ts` (19 cases) and
`Overview.overflow.test.tsx` (8 widths).

---

# Stage 8b — first real visual pass (UI UX Pro Max)

The Stage 8 rebuild was verified by tests and DOM dumps because no browser could
run in the sandbox. This stage is the first time the page was actually rendered
and looked at. A Chromium build was obtained through npm
(`@sparticuz/chromium` + Playwright), which finally made screenshots possible.

## What the skill said, and what was rejected

`search.py --design-system "ecommerce analytics dashboard monitoring B2B SaaS"`
returned **Glassmorphism + dark navy + Fira Code** and a *landing page* pattern.
That is wrong for an internal admin surface, so per the skill's own "verify the
result fits the product, retry narrower" rule it was re-queried by domain:

| Query | Verdict |
| --- | --- |
| `--domain style "minimal premium dashboard"` | **minimalism-and-swiss-style** — "Best For: Enterprise apps, dashboards, SaaS platforms". Adopted. |
| `--domain chart "proportion bar breakdown"` | Proportional data warns against donuts/sunburst for precision; length encoding is lowest-risk. Confirms stacked/plain bars. |
| `--domain typography` | Fira Code + Fira Sans. **Rejected** — a coding face in a merchant dashboard reads technical, not premium; the existing Instrument Sans / DM Sans pairing is kept. |
| `--design-system` output | Glass/dark/landing pattern. **Rejected** for the same reason. |

The one unexpected confirmation: the skill's *pre-delivery checklist* is almost
verbatim the constraints already in force here (Lucide not emoji,
cursor-pointer, visible focus, reduced motion, 4.5:1, 375/768/1024/1440).

## Defects found by rendering (all fixed)

Every one of these was invisible to jsdom, and several would have shipped:

1. **A 300px empty card** for "No verified priorities", with the icon alone
   centred and huge type. Now a compact one-row empty state; the whole block
   went from ~300px to ~110px.
2. **"Low" severity was painted green** — an open finding rendered in the
   success ramp, which inverts "colour only on problems". Now neutral.
3. **A 30px em dash** for a missing value rendered as a heavy black rule and
   read as a broken chart. Missing values now get a lighter, smaller, muted em
   dash.
4. **The KPI micro-bars were four 3px columns**, so one finding per tier
   produced four identical stubs that read as "….". Replaced with one stacked
   share bar.
5. **Column widths** left the Finding column under 300px, wrapping every title
   to three lines; "Ask Rev" wrapped inside its own pill. Fixed widths cut,
   Category moved to `xl`, Actions widened to 196px.
6. **A header/cell breakpoint mismatch** (`2xl` header, `xl` cells) shifted
   every column after Category. Both are now `xl`.
7. **The pulse panel printed its caption twice** and a stray black em dash when
   there were no findings.
8. **A blank lavender cell** — five KPI tiles in a two-column grid; the last
   tile now spans the row.
9. **`sr-only` inside a scrolling table** (`Row actions`) resolved its absolute
   position against the scroll box, not the cell, and widened the document by
   200–320px on phones. Fixed with a positioned wrapper, plus a regression test.

Points 5–9 are only findable by rendering. That is the skill's "assume the goal
has not been met until proven otherwise", applied literally.

## Layout corrections

- The page no longer repeats itself: coverage counts live in the strip, source
  freshness lives in the rail, and the severity mix appears once as a single
  stacked bar instead of three times.
- The queue keeps the wide column; the rail is quieter and shorter.
- Type scale widened between levels rather than adding weights (Swiss
  checklist: "clear type hierarchy, no unnecessary decoration").

## Verified

Chromium 131 via Playwright at 320/375/390/430/768/1024/1280/1512:
`scrollWidth − clientWidth === 0` on both the document and the scroll
container at every width. 2025 tests pass; build clean; lint has only the three
pre-existing `no-this-alias` errors.

**Note on the user's screenshot:** the large blank area below the briefing
header was not a render failure. `fullPage` screenshots of this app capture only
the viewport, because `main` is the scroll container (`.cc-scroll`); everything
below the fold was cut, not missing.

---

# Stage 8c — KPI cards to the supplied reference

Reference supplied by the user (`image-4.png`): four separate cards — icon
chip, label, value, small chart mark — with one card filled in the accent colour
to mark it active. The user's note on the previous strip: *"just separated by
lines, and no real dashboard design"*.

That is correct, and the previous treatment had a doctrinal error of my own
making. `dashboard-design` says *"tiles divided by hairlines, not seven floating
cards"* — but that rule is scoped to tiles that merely report. These cards
select the metric the pulse panel draws, so they were already interactive and
already carried per-card state. The hairline treatment hid both facts.

The applicable ui-ux-pro-max style is **Bento Box Grid** — "modular cards,
rounded corners (16–24px), soft shadows, clean hierarchy, neutral backgrounds" —
whose `Best For` explicitly lists dashboards and dashboard tiles.

## What changed

| Before | After |
| --- | --- |
| One card, 1px hairline grid, 7px radius | Five separate cards, `rounded-2xl` (16px), soft layered shadow |
| Icon inline with label at 12.5px | Icon in a 28px tinted circular chip |
| Selection = faint inner tint + ring | Selection = card filled with `dc-primary`, white type, accent shadow |
| No chart mark | Categorical mini-bars where a distribution exists |
| Value 20px | Value 26px display, tabular |

## What was deliberately not changed

- **No invented deltas.** The reference's cards are decorative; ours carry real
  metrics, and the contract has no previous period, so no card shows a signed
  percentage. `statusBoard.test.ts` asserts this.
- **No fake sparkline.** The reference shows a smooth trend line. The payload
  carries *distributions*, not daily points, so the only chart mark is a
  categorical bar group on Open issues. A line would imply a time axis that
  does not exist.
- **No progress meters.** A first pass added a filled ratio track for coverage,
  evaluation and health; rendered, they read as "how far through a task". They
  were removed — the fraction is already stated as `1/1` and `5/6`.
- **Missing is not zero.** A metric with no value keeps the muted em dash.
- **Accessibility.** `aria-pressed` on selectable cards, `aria-describedby`
  tooltips, focus ring, and the filled state is not the only carrier of
  meaning — the value and label are white-on-accent at 4.5:1+.

## Verified

Rendered in Chromium at 390px and 1512px: cards separate, stack 2-up on phones,
fifth card spanning the row, `document.scrollWidth − clientWidth === 0`.
2029 tests pass; lint unchanged (3 pre-existing errors).

---

# Stage 8d — priority queue row rebuilt

Reported from production with a screenshot: one row filling 360px, the title
wrapped to eight lines, and a stray `·` dangling below it. The user's verdict:
*"this is very bad for the UI."*

## Root cause — the columns measured the wrong box

The queue table carried six columns, four of them **fixed width**:

```
# 44 + Category 132 + Severity 104 + Detected 92 + Actions 196 = 568px fixed
```

But the queue panel is `lg:col-span-8` — it only ever occupies about two thirds
of the page. At a 1280px viewport the table was **649px wide**, so the Finding
column was left **67px**. Titles wrapped one word per line (8 lines), the row
grew to **208px**, and at the reported viewport ~360px.

The columns were switched on by **viewport** breakpoints (`xl:table-cell`) while
the table is sized by its **card**. That is the whole bug: a breakpoint that
watches the window cannot know the container is narrow.

Measured in Chromium, before → after:

| viewport | table width | finding column | row height |
| --- | --- | --- | --- |
| 1024 | 479px | 121 → **233px** | 142 → **104px** |
| 1280 | 649px | 67 → **356px** | 208 → **87px** |
| 1366 | 707px | 125 → **356px** | 128 → **87px** |

## The fix

**Three columns, not six.** Severity, category and detected time moved onto a
metadata line inside the finding cell, below the title. Fixed track drops from
568px to 44px + actions, so the title absorbs all slack at any card width. The
row now reads top-down — *what*, then *how bad / where / when* — which is the
scannability the six-column version was trying to buy and failing.

**Title clamped to two lines** with the full text on `title` and in the drawer.
The ui-ux-pro-max rule is explicit: *"Truncate with ellipsis and expand option.
Don't: overflow or broken layout."*

**The stray `·` was a structural bug, not a styling one.** The caption was a
`flex flex-wrap` row with the separator as its own child, so any wrap stranded
it as an isolated item. It is now a **single text flow**: a `·` between two
words is just a character and can never detach.

**Zero keeps its noun.** An observation of `0` rendered as a bare bold `0` with
its label truncated away on narrow columns, reading like a page number. It now
reads `0 orders` — folded into the scenario phrase so the numeral and its noun
cannot be split.

## Tests

`PriorityQueueTable.test.tsx` (new, 5 cases) guards the contract, not pixels —
jsdom has no layout, so what can be pinned is what produced the layout: three
columns with no breakpoint hiding, no fixed width on the finding column, a
clamped title, severity/category/detected present on the row, and a caption
that is a text flow rather than a flex row.

Two existing tests were updated, not weakened: the hierarchy test asserted a
`Severity` **columnheader** (now a labelled pill in the finding cell) and the
responsive test asserted *every* table hides columns (the queue must not — that
behaviour was the bug). Both replacements are strictly more specific.

2034 tests pass; build clean; lint unchanged (3 pre-existing).

---

# Stage 8e — header greeting and alignment

Reported with a screenshot of the page header: *"things look a little
misplaced, and there's no daily greetings here."*

## The greeting

A full greeting system already existed in `lib/commandCenterWelcome.ts` —
timezone-aware, name-resolving, and covered by 20+ tests — but **the Overview
page never called it**. The only greeting on the surface was inside the queue's
empty state, a leftover from the Stage 8 decision to fold the standalone welcome
band into the page.

The page now calls `formatWelcomeGreeting` directly. Two properties are kept:

- **The name is never invented.** The merchant's name is appended only when one
  is actually recorded on the authenticated profile. With no name it degrades
  to `Good morning.` — never `Good morning, undefined`.
- **The clock stays live.** A greeting computed once at mount goes stale; leave
  the tab open past noon and it still says "Good morning". The time is re-read
  every 60s.

Language stays English. The user's list ("howdy", "Hiii", "all") was read as
examples of a greeting existing at all, not as a request for randomness —
randomised salutations on an operational surface would be noise, and there is
no locale plumbing in the app to support a second language honestly.

**The greeting is a separate `<p>`, never part of the `<h1>`.** A time-of-day
salutation inside a heading is noise in a document outline and would break every
label and test that names the page. The heading's accessible name stays exactly
`Operational overview`; a test asserts this.

## The alignment

The order is **store eyebrow → title → greeting**. A first attempt placed the
greeting between the eyebrow and the heading; rendered, that made the 26px page
title read like a caption beneath a sentence. The greeting now descends from the
title as its supporting line, so the eye goes store → page name → salutation.

Measured in Chromium at 1512px: header 61px tall, h1 top 151.75, pills top
167.5 — the action group sits level with the title block rather than floating
above it.

## Verified

Greeting present and correct at every period (`04:00` is still "evening", since
the morning boundary is 05:00). Zero overflow at 320 / 375 / 390 / 430 / 768 /
1024 / 1280 / 1512. 2038 tests pass; build clean; lint unchanged.

---

# Stage 8f — "Open issues by severity" as a composition ring

Reported: the stacked-bar card was "too lame". The reference supplied
(`image-8.png`) is a donut with the figure in the hub, and the encoding rule
was stated explicitly:

> "it should be 100% every time, the colour with the highest number gets the
> most space"

plus a fixed colour map: **High → red, Medium → grey, Low → "our blue"**.

## The encoding

The ring is a **composition**, not a gauge. Every arc sums to the full
circumference, so it is always "100%", and slices are sorted descending before
drawing so the largest count starts at 12 o'clock and owns the largest arc.
That is also the chart guidance's rule: *"Largest slice at 12 o'clock."*

Two things the reference does that were **not** copied:

- **No percentage in the hub.** The reference shows `36%` over `3.6GB/10GB`,
  but that only means something because the ring has a *target*. Ours has no
  target, so a percentage would be a tautology (it is always 100%). The hub
  carries the raw count and the word "issues".
- **No rank-coloured slices.** Colour is bound to *severity*, never assigned
  by rank. A category that changed colour as it overtook another would be
  unreadable across renders.

## Accessibility — the part a donut normally fails

The skill grades a donut `risk:high`: *"unlabeled color-only slices are
inaccessible. Use direct labels and patterns, with a non-pie fallback."* Three
things satisfy that:

1. **Direct labels** — the legend names every slice with count and share.
2. **Non-pie fallback** — the legend *is* the fallback; the data survives with
   the ring hidden.
3. **A screen-reader table** — the SVG is `aria-hidden`; a visually-hidden list
   carries "High: 2 of 4 (50%)" for every slice.

## The animation — and the bug it caused

Each arc sweeps into place clockwise, staggered 110ms, over 550ms on
`cubic-bezier(0.4, 0, 0.2, 1)`.

The first implementation animated `stroke-dasharray` from `0 999` to `inherit`.
`inherit` is not a valid interpolation target, so the browser **dropped the
animation and the computed dash became `none`** — which rendered the entire
ring as one flat grey track. Caught only by rendering it: the DOM attributes
looked correct while `getComputedStyle().strokeDasharray` returned `none`.

Fixed by animating `stroke-dashoffset` instead (from one full circumference),
leaving the per-slice dash geometry untouched. Verified by sampling the
computed offset during load: `320px → 299 → 200 → 78 → 6`.

`prefers-reduced-motion: reduce` disables the sweep entirely and keeps the
final geometry intact — verified in a reduced-motion browser context
(`animation-name: none`, dash array intact).

## Verified

Rendered in Chromium at 320 / 390 / 768 / 1024 / 1512 — zero overflow. Arc
geometry read back from the live DOM: 5/2/1 counts produce 63% / 25% / 13%,
in grey / red / blue. 2052 tests pass; build clean; lint unchanged.

---

# Stage 8g — the investigation takeover

Reported: *"when revluma is investigating something, it doesn't tell the user,
it just goes quiet"* — plus a request for a cinematic "hacker" treatment with
the orb returning to normal once the investigation ends.

The diagnosis was narrower than the request implied. The state machine was
already correct: `useRevLiveCall` sets `activity = "checking"` while
investigations are in flight, and the full-screen stage already knew. What was
missing was that **"Checking your store…" was the entire feedback**. No step,
no sense of progress, no evidence anything was happening.

## What ships

While `activity === "checking"` **and** the view is full-screen, the stage
becomes the investigation view:

- **A dark field of falling glyphs** — hex/operator characters, 26 columns,
  deterministic (seeded PRNG, so a re-render never reshuffles the screen).
- **A named pipeline step** that rotates every 2.6s and *holds on the last*
  rather than looping, so a long run does not appear to restart.
- **A plain-language detail line** for the current step.
- **An elapsed timer**, so a long wait is visibly moving.

When the investigation finishes the activity flips to `rev`/`listening`, the
flag goes false, and the normal call orb returns.

## The honesty constraint

The steps are real phases of the grounded investigation pipeline, and the
**detail line is the point** — this feature exists because the screen was
silent. If the rain were deleted, the screen would still answer "what is
happening?".

There is deliberately **no percentage and no progress bar**: the transport does
not report per-stage completion, so any figure would be invented. A test
asserts no stage label or detail contains a `%`.

## Motion budget

The skill's rule is *"animate 1–2 key elements per view maximum"*. The rain is
the one moving element; the step text cross-fades rather than sliding so it
does not compete.

`prefers-reduced-motion: reduce` removes the rain, the scan sweep and the grid
pulse entirely — the overlay is `display: none` — and the status block keeps
updating because it is *text*, not motion.

## Why `pointer-events-none`

The takeover is a backdrop behind the call stage's own content column, not a
modal over a modal. The controls underneath stay reachable and focus order is
untouched. The overlay is also `aria-hidden`; the status block inside the
content column is the accessible channel.

## Verified

Rendered at 1512×900 and 390×844: glyph rain reads as a field (an early build
used short glyph *blocks*, which left most columns off-screen and looked like a
near-empty screen — fixed with 34-row streams), status legible over the rain
via a backdrop scrim, zero horizontal overflow. Reduced-motion context confirms
`animation-name: none` with the status still rendered.

2070 tests pass; build clean; lint unchanged.

---

# Stage 8h — remove the per-source freshness panel

Requested: *"this is not needed to be shown to the users, please remove it."*

The panel listed all 22 internal resources — `shop identity`, `order line_items`,
`inventory levels`, `webhook_subscriptions` — with a per-source age. Correct
call: those are **sync plumbing**, not something a merchant acts on. Nothing in
the list tells you what to do; the only actionable fact is the count, and the
Evidence coverage KPI card already carries that as `22 / 22 sources`.

## What changed

- `EvidenceCoverageCard` removed from the Overview rail.
- The component module is **kept**, not deleted: its `resolveCoverageTiles`
  unit tests still pass and it is the record of how coverage was modelled. If
  per-source freshness is ever wanted again — most likely in an operator view
  rather than the merchant dashboard — it is one import away.
- The rail now holds the pulse ring alone. Measured: rail height 600px → **214px**,
  no gap left behind, no horizontal overflow.

## Tests updated, not deleted

Four assertions pinned the removed panel. Three dropped it silently, which
would let the panel quietly return; the replacements are explicit instead:

- `Overview.test.tsx` ordering: the chain now reads rail → activity directly,
  with a comment naming what used to sit between them.
- `Overview.workspace.test.tsx`: the old test asserted "pulse, then freshness".
  It now asserts the pulse is present **and that a "Source freshness" heading
  does not exist**, so reintroducing the panel fails a test rather than
  passing unnoticed.
- The `#evidence-coverage` anchor was removed from the anchored-section list;
  that id lived only on this card.

2070 tests pass; build clean; lint unchanged.

---

# Stage 8i — the Siri Wave Line orb in the in-chat call bar

Requested: the "Siri Wave Line" animated assistant orb from a Next.js registry
snippet, used **in the in-chat call bar** (not the full-screen stage, which
already has the plasma orb and the investigation takeover).

## The port

The snippet targets Next.js + React 19. Three things did not transfer:

| Source | Here | Why |
| --- | --- | --- |
| `'use client'` directives | removed | Vite app; the directive is a no-op string |
| `ref` as a prop on `OrbProps` | internal callback ref | React 18 does not forward `ref` through props |
| `orb-pill.module.css` | not ported | this codebase has no CSS modules, and the pill was not requested |
| `readDark()` via `matchMedia` | `isDark` prop | the app already resolves theme in its store; re-detecting would let the orb disagree with its surroundings on a manual toggle |

The utility files also lost the `.ts`/`.tsx` split of the snippet's registry
layout and live together under `components/rev/orb/`, matching how the rest of
this codebase is organised.

## What was kept exactly

The wave model: four stacked curves, each a Gaussian-enveloped sine
(`env = 2/(2+u⁴)`, squared, times an edge taper), blended between per-state
parameter tables whose weights are normalised to sum to 1. State carries the
shape: idle is a nearly flat line, listening ripples, thinking pulses,
speaking flows fast.

The level input is the call's **real** amplitude — the merchant's input while
they talk, Rev's output while Rev talks — and a negative value means "no live
audio", which sends the orb to its procedural `stateEnergy` animation rather
than faking loudness.

## Two rendering fixes

**Faintness at small size.** The design is tuned for a ~168px hero; every alpha
and line weight is a fraction of the box, so at 44px the wave was a hairline.
Small canvases now get 1.55× fill and a 1px minimum stroke.

**Colour.** The snippet's cyan→magenta default is not this product's palette.
The bar passes the app's brand ramp (violet in light, pale blue→lavender in
dark) so the orb belongs to the surrounding UI.

## Verified

Rendered in Chromium at 4× on a five-state strip: painted-pixel payload scales
326 (idle) → 440 (connecting) → 1028 (listening) → 654 (thinking) → 1136
(speaking), i.e. the shape actually responds to state rather than merely
animating. The orb fits the 44px slot at 380px viewport width with no clipping.

`prefers-reduced-motion` holds the frame still and stops the loop once the
state mix settles. The error state's shake is skipped under reduced motion.

2082 tests pass; build clean; lint unchanged.

---

# Stage 8j — "Today's Brief"

The operational briefing was rebuilt around one question a merchant actually
asks: *what happened in my store today?* The old card answered a different
question — *what does Revluma know, and how sure is it?* — in the vocabulary of
the people who built it. It has been replaced.

## What the card is now

```
┌─ Today's brief ─────────────────────── 4 December ─┐
│  ● No major issue established              ⟳ Update │
│                                                     │
│  ┌───────────────────────────────────────────────┐  │
│  │ QUICK SUMMARY                                 │  │
│  │ Trade held up while checkout slipped          │  │
│  │ You made $2,140 across 18 orders today…       │  │
│  │ ─────────────────────────────────────────     │  │
│  │ Revenue   Orders   Units sold                 │  │
│  │ $2,140       18        26                     │  │
│  └───────────────────────────────────────────────┘  │
│                                                     │
│  WHAT HAPPENED                                      │
│  ┃ NEW       Sales passed $2,000 today              │
│  ┃           …explanation…                          │
│  ┃ ● ONGOING Most visitors stopped at checkout      │
│  ⌄ View full brief (2 more)                         │
└─────────────────────────────────────────────────────┘
```

Two layers, and the nesting is deliberate. **Quick summary is its own card
inside the brief card** — a distinct surface you could lift out and hand to
someone. **The development list sits below it, never inside it**, because a
summary that contains the detail is no longer a summary.

## Rules that are load-bearing

**Cap at three.** Three developments are visible; the rest live behind one
disclosure that names the count (`View full brief (2 more)`). Four or more and
the card becomes a list to work through rather than a brief to read.

**Newness is not danger.** `New` is the brand violet, `Ongoing` is neutral and
`Resolved` is green. Labelling `New` in amber made three ordinary new rows read
as three warnings on a day with no problem at all. Lifecycle says *when*, never
*how bad*.

**No plumbing, anywhere.** The resolver filters system vocabulary
(`synced`, `webhook`, `backfill`, `scopes`, …) out of development titles, and
the technical reference drawer, evidence coverage grid, operational data health
panel and "how this briefing was prepared" disclosure are all gone from the
merchant surface. Provenance belongs in support tooling.

**Never invent a comparison.** Revenue, orders and units come from recorded
metrics, formatted, with no computed delta. The user's numbers are shown; the
story around them is the resolver's own copy.

**Missing is not zero.** A metric that is unavailable, null, or an
*unverified* zero is omitted from the summary entirely. A dash spends the same
attention as a number and buys nothing.

**Quiet is not the same as blind.** `Nothing meaningful has changed yet today`
and `We can't brief you yet` are different sentences for different states. A
merchant must never be told the store is calm when the store could not be read.

**A connected store is not a verified one.** When the brief cannot see
everything, it says so in its own words ("Based on 2 of 4 sources. Part of your
store couldn't be read…"). When every *source* is verified but a non-source
capability is unproven, the copy switches to "Covering all 2 sources. Some store
capabilities are still unconfirmed" — it must never send a merchant hunting for
a data problem that does not exist.

## Measured

Rendered in Chromium at 2× in a 720px column and at 390px:
rich 628px / 755px tall, quiet 340px, unreadable 287px. No horizontal overflow
at 390px (`scrollWidth === clientWidth`), including the expanded five-row
state. Summary card transitions collapse to ~0s under `prefers-reduced-motion`.

2089 tests across 111 files; build clean; lint unchanged.

---

# Stage 8k — Sync telemetry removed

The **Sync telemetry** disclosure sat at the very bottom of the Command Center,
below the activity band, and scrolled past the end of the visible page. It was
sync plumbing — the same category the merchant surface has been shedding since
Stage 8h — and it is now gone, along with the trailing footer line that
repeated "Figures reflect the last successful synchronization only. Signed in
as …".

The page now ends at **Signals & recorded activity**. Nothing follows it.

`SyncTelemetryCard` and its resolver stay in the repo (still unit-tested) but
are unmounted, matching how the source-freshness card was retired: deleting the
module would throw away working coverage logic the moment a support surface
needs it.

---

# Stage 9 — Today's Brief, production rebuild

Applied the **ui-ux-pro-max** skill's *Minimalism & Swiss Style* recommendation
for enterprise dashboards (grid, restrained surfaces, typographic hierarchy,
no decorative chrome) **to Revluma's own tokens** rather than importing the
skill's suggested palette — the product already has a visual language, and a
second one would be a defect, not a redesign.

The card was rebuilt from a widget into a briefing, and promoted from a
collapsed disclosure at the bottom of the page to **Band 2, above the KPI
strip and the work queue**. A merchant should not have to click to read the
one thing the product exists to tell them.

## Structure

```
Today's Brief                                  ● Development detected  ⟳
Your store's most important developments.
Friday 4 December · Today · America/New York
┌─ EXECUTIVE SUMMARY ────────────────────────────────────────────────┐
│ Trade held up while checkout slipped                               │
│ You made $2,140 across 18 orders today…                            │
│ ──────────────────────────────────────────────────────────────     │
│ Net sales   Orders   Checkout conversion   Abandoned checkouts     │
│ $42.5K      312      76.9%                 9                       │
│ −5.2%       −7.4%    —                     +50%                    │
└────────────────────────────────────────────────────────────────────┘
WHAT CHANGED
┃ NEW      Sales passed $2,000 today
┃ ONGOING  Most visitors stopped at checkout
⌄ View full brief (2 more)
┌─ INVESTIGATE NEXT ─────────────────────────────────────────────────┐
│ Checkout completion fell                                           │
│ Completed checkouts fell 18% versus the comparison period…         │
│ Investigate with Rev →                                             │
└────────────────────────────────────────────────────────────────────┘
```

## Evidence rules, and where each lives

| Rule | Enforced in |
|---|---|
| A missing value is never rendered as `0` | `resolveBriefMetrics` filters before the strip sees it |
| A comparison appears only with complete coverage | `BriefMetric.change` is `null` unless `data_quality === "complete"` |
| A change from a zero baseline is undefined | `safeChangePct` returns `null` when `previous === 0` |
| A comparison never crosses currencies | inherited from the backend's per-indicator `change_pct`, never recomputed |
| An approximate figure keeps its exact value | `formatMoney` returns `{short, exact}`; `exact` goes in `title` |
| Colour is never the only signal | every tone also carries a word (`NEW`, `Development detected`, `EVIDENCE STALE`) |
| No finding is invented to fill space | `resolveNextFocus` borrows the backend's own ladder; the empty case says so |
| Repetition is not urgency | lifecycle is recency: violet / neutral / green, never three ambers |
| A slug is never merchant copy | `humanisePeriodKind` maps `current_and_previous_utc_day` → `Today` |

## Density decisions that were measured, not guessed

- **Four figures maximum.** Stated rules beat implicit ones; the fourth is only
  added when it is a genuinely different kind of fact (conversion, not another
  order count).
- **Three developments, then a disclosure.** Beyond three the card reads as a
  work queue.
- **2-up figures on phones.** 4-up at 320px clipped "Checkout conversi…" and
  "−5.2% vs previou…". Labels now wrap instead of clipping, and below `sm` the
  comparison keeps the percentage and drops the qualifier — the percentage is
  the fact, the qualifier is context the expanded brief already states.

## Measured

Rendered in Chromium at 1440 / 768 / 390 / 320 px: card 749 / 751 / 978 / 1108 px
tall, **no horizontal overflow at any width**. Six states exercised from the
dev harness (rich, priority, quiet, unreadable, stale, partial-metrics).

2098 tests across 111 files; build clean; lint unchanged (41 pre-existing
problems before and after, none in new files).

---

# Stage 10 — Store Performance, and the chart that was refused

Store Performance answers four questions in a fixed order: **how much business
was generated** (the four primaries), **whether that is improving or declining**
(the comparison rail), **what is driving the change** (the composition bar), and
**what deserves attention** (verified findings). It sits between Today's Brief
and the KPI strip, because the brief raises the trading question and this
section answers it.

## The decision that shaped everything

The specification asked for a performance-trends chart. **There is no time
series in the payload.** `commandCenterService` and `businessHealth` carry one
current value and one comparison value per indicator — no `daily`, `series`,
`by_day` or `timeseries` field exists anywhere in either service.

A line drawn through two points is not a trend; it is a slope drawn through
invention. The dashboard guidance is explicit on this point — its chart domain
says *"When NOT to Use: no time dimension exists"* — and `recharts` is installed
but stays unused.

What replaced it:

- a **comparison rail** with real previous/current/change values,
- a one-line statement of *why* there is no chart, and what would change that,
- and a **composition bar** for the one distribution the contract genuinely
  supports.

Both are more useful than a beautiful lie. The chart returns the day the
backend books a daily series; nothing else in the section has to change.

## The AOV that was refused

Average order value is absent from the command-center contract (it exists only
in Rev chat). Computing `net ÷ order_count` in React would have produced a
plausible number that duplicates backend domain logic and can drift from every
other surface. The section does not show it, and the omission is deliberate.

## Gross ≠ net + refunds + discounts

The composition bar initially added discounts to the denominator as a third
slice. `businessHealthRepository` documents the actual rule:

```
gross = net + refunds      // "the exact algebraic inverse of net = gross - refunds"
```

Discounts are **already deducted inside the order total**. Adding them
double-counted them and pushed the shares past 100%. They are now named in the
prose ("discounts are already reflected in these totals") instead of being
drawn as a slice they are not.

This is the kind of error a chart hides and a sentence exposes.

## Rules that are load-bearing

| Rule | Where it is enforced |
|---|---|
| A metric the backend cannot evidence is absent, never zero | `buildMetric` returns `null` when `indicator.value == null` |
| A comparison needs complete coverage for *that metric* | `changePct` is `null` unless `data_quality === "complete"` |
| Partial coverage is marked per metric, not per section | the `Partial` chip, plus `limitation` from the backend |
| The ISO code travels with every amount | `formatPerformanceMoney` appends `USD`, so `$` is never ambiguous |
| A figure is never broken mid-number | `amount` and `currency` are separate nodes; the code wraps, the number does not |
| Unknown freshness stays unknown | `figuresUpdatedAt` returns `null` rather than "just now" |
| "Verified" is derived, not claimed | mirrors the backend's own `verified_observation` + high/moderate rule |
| Hypotheses never appear as performance | findings failing the derived gate are dropped, not softened |
| The period control is the existing one | `REPORTING_PERIOD_OPTIONS` + `selectPeriod`, no second state |
| No internal vocabulary reaches the merchant | "as of", not "synced"; no `payload`, `contract`, `insufficient_evidence` |

## Density decisions that were measured

- **Four primaries, two columns below `lg`.** At 320px four columns clipped the
  change column; the comparison rail switches from a table to a stacked pair
  list below `md` rather than shrinking four columns into 295px.
- **Compaction starts at a million.** A store turning over $42k a week needs
  `$42,510.50`, not `$42.5K`; the cents are what a merchant reconciles against.
- **11px is the floor.** Every sub-11px label in the first draft was raised;
  measured minimum rendered font is now 11px at every width.

## Measured

Chromium at 320 / 375 / 414 / 768 / 1024 / 1440 px: **no horizontal overflow and
zero elements extending past the section box at any width**, minimum rendered
font 11px. Nine states exercised from the dev harness (`rich`, `growing`,
`quiet`, `no-orders`, `partial`, `stale`, `no-history`, `single-metric`,
`large`).

2169 tests across 113 files (baseline 2098/111 + 71 new). Build clean. `tsc`
adds **no** new errors against the 124 pre-existing ones on `main`. Lint: 41
pre-existing problems, identical before and after this stage, none in new files.

## Known duplication, asserted rather than hidden

Net sales rendered twice on first paint: once as the Store Performance headline,
once inside "Supporting intelligence" as a line of evidence. **This is no longer
true** — Store Performance moved to its own screen in Stage 12, so the figure now
renders once on the Command Center. `Overview.test.tsx` asserts the count is
exactly **1** and that `[data-section="store-performance"]` is absent.

---

## Stage 12 Addendum — Today's Brief and Store Performance as screens (2026-12-04)

Both were bands inside the Command Center; each is now its own route with its own
sidebar entry (`/dashboard/brief`, `/dashboard/performance`), and the Command
Center no longer renders either. Routes, not `?section=` deep links: each is a
place a merchant navigates *to*, and a route gives it a title, a bookmarkable URL
and a rail entry.

**Relocation, not rewrite.** The same `OperationalBriefingSection` and
`StorePerformanceSection` render the same `rev-command-center-v1` payload from
the same endpoint. A screen cannot drift from the evidence it cites. Store
Performance reuses the existing reporting-period state; no new charting
dependency, no new period control, no duplicated KPI strip or priority queue.

**Two problems the move exposed.**

1. *Duplicate titles.* Both sections already owned a full header. Each gained a
   `level` prop (`h1` as a page, `h2` as a band) rather than a second title above
   it — same visual weight, valid document outline.
2. *A second fetch.* `useCommandCenter` owns state per call site, so calling it
   again inside a header started a second request and a second copy of the
   payload: the header read "No store connected" while the page's payload named
   the store. Shared components now take `data` as a prop, and each screen is
   asserted to call `/rev/command-center` and nothing else.

**Deep links checked, not assumed.** `?section=briefing|evidence|health` target
the *Evidence & readiness* disclosure, which stays on the Command Center, so no
anchor died. Only `#today-brief-heading` left, and it left with the brief.

## Stage 13 Addendum — the Command Center header is a greeting (2026-12-04)

The title row was removed: store eyebrow, `h1`, greeting sub-line, readiness pill,
snapshot pill, refresh button and status banner. The page now opens with one
sentence addressed to the merchant.

**What each removal cost, and where the fact survives:**

| Removed | Where the fact still lives |
|---|---|
| Store eyebrow | The sidebar names the store; the breadcrumb names the page |
| `Operational overview` (visible) | Kept as `sr-only` `h1` — see below |
| `N / M sources verified` pill | KPI strip: `22/22 · sources · all verified`, with a full definition |
| `Refreshing data` / `Syncing now` pill | The hook polls every 60s and on window focus |
| Refresh button | Same — polling plus focus refetch, no manual control to drift |
| `Data stale` banner | Priority queue's stale strip, KPI coverage line, Data readiness |

**The `h1` is visually hidden, not deleted.** A document that starts at `h2`
gives screen-reader users no name for the page and no anchor for outline
navigation. `.sr-only` keeps every label that names the page resolving while the
visible top of the page is the greeting alone — which is what was asked for.

**The greeting must not describe a store that is not there.** With the eyebrow
gone, a store-less merchant would have read "here's your store at a glance." The
supporting line now branches on `context.store` and says *"no store is connected
yet, so there is nothing to show."* Pinned in `Overview.test.tsx`.

**The refresh button's absence was verified, not assumed.** `useCommandCenter`
refetches on a 60-second interval and on window focus, so removing the control
does not remove the ability to get current data; it removes a control that could
disagree with the polling.

## Measured

2185 tests across 115 files. Build clean. `tsc` 124 — the pre-existing baseline,
unchanged. Lint 41 (3 errors, 38 warnings) — unchanged, none in changed files.
Nineteen tests that pinned the removed header were retargeted to assert its
*absence*, so a partial removal that leaves a pill behind fails the suite.

---

## Stage 14 Addendum — Operational Brief reborn as a document (2026-12-04)

Today's Brief is rebuilt to the supplied reference: a masthead that states the
window, then six lettered sections read in order — **A** executive briefing,
**B** performance overview, **C** critical developments, **D** intelligence
findings, **E** recommended priorities, **F** monitoring & history.

The reading order is the design. A → B answers *what happened and what are the
numbers*; the C/E split answers *what to do* (wide column) against *what changed*
(narrow column); D is the evidence layer that keeps claims honest; F is continuity.

### Where the mapping lives

`src/lib/operationalBriefModel.ts` resolves the payload into plain objects with
`null` for anything the data cannot support. The renderer
(`OperationalBriefDocument`) reads only that model. Consequences:

- A section with no data is **absent**, not rendered empty with placeholder copy.
- The same rules are unit-testable without a browser (`operationalBriefModel.test.ts`, 19 cases).

### The reference is a mockup, not a data source

The supplied HTML carried demo figures — `$42,180.00`, `94% Telemetry Verified`,
`142 express-wallet sessions`, `-11.4%`. **None is hardcoded.** Each maps to a
real field:

| Reference element | Real source |
|---|---|
| `94% Telemetry Verified` | computed from `evidence.resources` availability; withheld entirely when no resource is reported, because a percentage of nothing is not 100% |
| Metric value + change chip | `metrics[].value` + `business_health.indicators[].change_pct`; a chip appears only when the backend computed one |
| `F-01/F-02/F-03` tabs | position in the ranked findings that actually carry observations |
| `142 sessions` quantum | the finding's own `evidence.observations` count |
| Verified evidence / Possible factors | `evidence.observations` vs `confidence.rationale` — never merged |
| Window line | `context.reporting_period` + `comparison_period` |

### Disclosures that had to survive

The rebuild initially **lost the stale disclosure** — caught by a test, not by
review. Restored as two things: an always-visible evidence-quality chip (shown
even when the news is good, so its absence can never be read as "verified") and,
when stale, an explicit sentence: *"These figures describe the last successful
synchronization, not current trading."*

### Motion

Per the ui-ux-pro-max guidelines (animate 1–2 key elements, honour reduced
motion): sections rise 10px as they enter the viewport **once**; summary cards,
metrics, priorities and development rows stagger 40–60ms on mount; the findings
panel cross-fades on tab change; the priority arrow nudges 2px on hover. Every
one is gated on `useReducedMotion()` and every transform class pairs with
`motion-reduce:`. `IntersectionObserver` is stubbed in `src/test/setup.ts` so
jsdom exercises the settled state.

### One bug worth recording

`Reveal` accepted `aria-labelledby` and silently dropped it, leaving five
`<section>` elements as unnamed non-landmarks — a screen reader could not navigate
to "Critical developments" at all. It is now a declared prop, and
`TodaysBrief.test.tsx` asserts every section is a named landmark with no skipped
heading level.

## Measured

2208 tests across 116 files (baseline 2185/115). Build clean. `tsc` 124 — the
pre-existing baseline. Lint unchanged at 41 (3 errors, 38 warnings).
Dev harness at `/dashboard/__preview/brief-document` (DEV-only) for the four
states: `rich`, `sparse`, `partial`, `stale`.

---

## Stage 14b — Executive briefing rebuilt, and the Command Center reduced (2026-12-04)

### A. Executive briefing: the dead column

The supplied card rendered as two half-empty boxes side by side with a third
column missing. The cause was in the markup, not the styling:

```tsx
<div className="mt-5 grid grid-cols-1 gap-3 pt-1 md:grid-cols-3">
```

Three columns were hardcoded while the model emits *up to* three signals and
often only two. A missing third left a dead column; `grid` then stretched both
survivors to equal height, pinning one-line content to the top of a tall empty
box. Two correctness rules came out of it:

1. **A grid's column count must follow the content.** The signals now render
   through `SignalRow`, which splits proportionally to how many actually
   arrived: 4/8 when context + priority coexist, full-width when only a priority
   exists, an even two-up when no priority does. All three are asserted.
2. **Only actionable signals get a surface.** The friction signal is now
   rule-marked type on the page; the priority alone gets the raised panel. Equal
   cards asked the reader to perform a comparison the layout should have
   performed already.

### B. Confidence is not fabricated

`confidencePercent()` carried a comment saying it would not invent a number, and
then invented one (`high → 90`, `moderate → 75`). Every priority card therefore
printed `High · 90% conf.` against a payload whose
`confidence.numerical_score` is typed **`null`** — always, in every response.

Replaced with `confidenceScore() → number | null`, and `ConfidenceGauge` gained
two honest modes: a filled ring **with** a number only when the backend supplied
one, and a band-labelled ring with **no** number otherwise. Four tests pin it,
including `expect(label).not.toMatch(/%/)`.

> Rule: a gauge that reads "90%" when the evidence says only "high" is the exact
> failure the brief exists to prevent.

### C. Removed: Evidence & readiness, and Signals & recorded activity

Both bands were deleted by request, including the health indicators, data
readiness, recent signals, the signals table, the activity feed and sync
activity. **This was a disclosure change, not just a layout change** — the
following facts no longer appear anywhere on the Command Center:

| Disclosed fact | Where it lived | Status now |
|---|---|---|
| `Stale` chip + dated warning | Health indicators | Only the queue's sentence ("Underlying store data is stale…") survives |
| Per-resource `Limited access` / `Not yet synchronized` + reason | Health indicators | Gone from this page (kept in the component's own test) |
| `Last sync <relative>` | Health indicators | Gone; `Last synchronized` exists only on dead `OverviewTitleRow.tsx` |
| `Last success 16m ago` per resource | Data readiness | Gone |
| Revenue figure, metric definitions, currency | Health indicators | Gone (the KPI strip reports counts/coverage, never revenue) |
| System-vs-merchant activity distinction | Operational activity | Gone |
| The "cause is not established" caveat | Briefing panel | Gone |
| Signals table + sync telemetry | Activity band | Gone |

The user chose this explicitly over a compact status line. Recorded here so the
trade-off is a decision rather than an oversight. **Coverage still survives**: the
KPI strip's `Evidence coverage` tile reports `verified/total` and `N limited`, so
an unauthorized source still drags the ratio below 100% and can never read as an
all-clear.

Sidebar: `Signals` removed (it deep-linked to the deleted band and would have
scrolled nowhere) — the same reasoning that removed `Priorities`. Nav ownership
of `?section=` is derived from `MVP_NAV`, so the active-state logic needed no
change; a retained `?section=signals` bookmark is now inert and still announces
exactly one current page. `SECTION_VIEW_TITLES.signals` is retained dead so old
bookmarks keep a sane breadcrumb.

### Numbers

2212 tests / 117 files (was 2208/116). `tsc` **122** (was 124 — two test-only
errors removed with the `this`-aliasing spies). Lint **0 errors**, 41 warnings
(was 3 errors / 38 warnings; the 3 errors were pre-existing in files touched
here and are fixed). Build clean.

---

## Stage 14c — The band below the app (2026-12-04)

A strip of pale background scrolled into view beneath the dashboard. It was not
a stray element, a margin, or a rogue portal: it was **the page showing through**,
because the document was taller than the app shell.

```css
body   { min-height: 100vh; }   /* the LARGE viewport — toolbar collapsed */
.app-h { height: 100dvh; }      /* the CURRENT viewport — toolbar visible   */
```

`vh` and `dvh` are only equal while no dynamic browser chrome is showing. As soon
as a toolbar appears, `100vh` keeps the height it had and `100dvh` shrinks, so
`document = 100vh` while `the app = 100dvh`. The leftover is body background,
which is reachable by scrolling. Measured at **199px**.

The `@supports (height: 100dvh)` block was the trap: setting `height: 100dvh`
there does not replace the `100vh` above it, it *wins over* it — so the shell
shortened while `body` did not follow.

**Fix:** the same `@supports` branch now caps the body —
`.app-h{height:100dvh} body{min-height:100dvh}`. Verified in the built CSS, and
guarded by `src/pages/shellHeight.test.ts`, which fails if the two ever diverge
again. The test was confirmed to fail with the fix reverted.

**How the band was identified without a browser.** `#F6F6F4` — the band's exact
pixel colour, sampled from the screenshot — appears nowhere in the codebase as a
literal. It exists only as `--bg: 60 11% 96%` in the light theme, which is
`hsl(60, 11%, 96%)` = `#F6F6F4`. A colour that exists only as the body token,
covering full width below a hard edge, is the body. Chromium was installed to
measure directly but could not launch in this sandbox (missing `libnspr4` /
`libnss3`, no root, no apt), so the conclusion rests on the token match, the
`overflow-hidden` shell (which rules out internal content), and the emitted CSS.

> Caveat recorded honestly: the `vh`/`dvh` gap explains a band on any device with
> dynamic browser chrome, but not a 199px band on a plain 1440x900 desktop
> window, where the two are equal. If the band persists on desktop, the remaining
> suspect is page zoom (a smaller CSS viewport) and this fix is still correct but
> not sufficient — the shell's own background needed to match its content either
> way.

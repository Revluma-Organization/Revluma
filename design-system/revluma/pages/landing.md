# Landing page: "evidence ledger" (rebuild 2026-12)

Overrides MASTER.md for the public homepage (`Frontend/Landing`, served at `/`).

## Why this direction

Revluma's difference is not "AI for Shopify" (every competitor says that). It is
that Rev shows *how it knows*: every statement is graded Verified, Calculated,
Hypothesis or Unknown, and the pilot proof is reproducible. The page should feel
like a well-kept audit file, not a generic violet AI SaaS page.

## System

| Role | Value |
|------|-------|
| Paper (page) | `#F5F3EE`, deep `#ECE8DF`, card `#FFFDF9` |
| Night (dark sections) | `#0E0D14` |
| Ink | `#0C0A1D` / soft `#3F3D4E` / muted `#6E6C7A` |
| Rules | `#DCD7CB` / soft `#E8E4DA` |
| Accent (only one) | Revluma violet `#2B13CF`, `#A79DFF` on night |
| Leak figures | `#C2372C` |
| Grades | Verified `#0B7A4B`, Calculated `#2453B8`, Hypothesis `#9A5800`, Unknown `#5F5D68` |

- **Display:** Instrument Serif, with an italic accent line in every section title.
- **Body/UI:** Instrument Sans (same as the app).
- **Figures, indices, labels:** JetBrains Mono, tabular numbers.
- All fonts are bundled through Fontsource (no font CDN).
- Structure comes from thin rules, mono section indices (`01 ── THE GAP`) and
  ledger rows, not from stacks of rounded cards. No gradients, glassmorphism
  or 3D clip-art.

## Rules

- Grades always carry their text label. Colour is never the only signal.
- Every number is either from `PROOF` (pilot store, documented sources) or
  shown next to a "sample / demonstration data" label.
- No em-dashes, no "read-only" wording, no invented logos, metrics or testimonials.
- One orchestrated entrance in the hero (ledger rows stamp in), then quiet
  scroll reveals. Everything is visible with `prefers-reduced-motion`.
- The free scan is the primary action everywhere. Hero and closing forms hand
  the domain to the live scanner section (`revluma:scan` event).

## Page order

Hero (promise + scan + pilot ledger) → sources strip → 01 The gap → 02 How it
works (Detect, Investigate, Prioritize, Fix and verify) → 03 Meet Rev (live demo)
→ 04 Evidence grades (night) → 05 Proof → live scanner → 06 You stay in control
→ Pricing → FAQ → closing scan (night) → footer.

## Build

`Frontend/index.html` is a thin shell. `npm run build:embed` in
`Frontend/Landing` writes `landing-hero/site.js` and `landing-hero/site.css`.

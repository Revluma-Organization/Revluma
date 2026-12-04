/**
 * Command Center design contract.
 *
 * Two layers, deliberately separated:
 *
 * 1. `palette` (Revluma Master) — the brand anchors: violet CTA ramp, ink and
 *    line neutrals, semantic status colours, severity ramp. `cc`/`shell` stay
 *    literal (Tailwind's scanner + tests need them) and are asserted in sync.
 *
 * 2. `design` (Drive reference: revluma_dashboard_desktop / _mobile) — the
 *    Material-style light/dark role set that themes the rebuilt Command
 *    Center. Values are exposed as `--dc-*` CSS variables; Tailwind maps them
 *    to `dc-*` utilities so one class works in both themes.
 *
 * The Drive palette's primary (#2A14B4) is the deep violet the brand ramp
 * already converges on; the brand ramp remains the CTA/identity colour and
 * `design.light.primary` dresses interactive structure (tabs, rails, chart).
 */
export const cc = {
  page: "mx-auto w-full min-w-0 max-w-[1360px] space-y-5 overflow-x-clip pb-14 text-[#17191F]",
  surface: "min-w-0 rounded-2xl border border-[#E7E9EF] bg-white",
  surfaceSubtle: "min-w-0 rounded-xl border border-[#E7E9EF] bg-[#F8F9FB]",
  intelligence: "min-w-0 overflow-hidden rounded-2xl border border-[#D8D7FA] bg-white",
  title: "text-[1.75rem] font-semibold leading-[1.2] tracking-[-0.03em] text-[#17191F] sm:text-[2rem]",
  sectionTitle: "text-[1.0625rem] font-semibold leading-6 tracking-[-0.015em] text-[#17191F]",
  cardTitle: "text-xs font-semibold text-[#17191F]",
  body: "text-sm leading-6 text-[#343844]",
  muted: "text-[#707582]",
  metadata: "text-xs leading-5 text-[#707582]",
  primary: "inline-flex cursor-pointer min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-[#4438E8] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#372CD1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4438E8] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55",
  secondary: "inline-flex cursor-pointer min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-[#D9DCE5] bg-white px-3.5 text-xs font-semibold text-[#17191F] transition-colors hover:bg-[#F4F5F8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4438E8] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55",
  disclosure: "cursor-pointer rounded text-xs font-semibold text-[#4438E8] transition-colors hover:text-[#372CD1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4438E8] focus-visible:ring-offset-2",
  focus: "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#4438E8] focus-visible:ring-offset-2",
  divider: "border-[#E7E9EF]",
  positive: "text-[#067647]",
  negative: "text-[#B42318]",
  warning: "text-[#92400E]",
} as const;

export const shell = {
  sidebar: "bg-[#111318] text-white border-[#292d36]",
  sidebarMuted: "text-[#aeb5c2]",
  sidebarHover: "hover:bg-white/[0.07] hover:text-white",
  sidebarActive: "bg-[#1F06AC] text-white",
  workspace: "bg-[#F4F5F8] text-[#17191F]",
  focus: "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8f86ff] focus-visible:ring-offset-2 focus-visible:ring-offset-[#111318]",
} as const;

/**
 * Revluma Master palette: the single source of truth for every raw color
 * value in command-center (see design-system/revluma/MASTER.md).
 *
 * Consumption rules:
 * - Tailwind classes: use the theme utilities derived from this object
 *   (`bg-brand`, `text-ink-muted`, `border-line-soft`, …). tailwind.config.ts
 *   imports `palette`, so theme values cannot drift.
 * - Inline styles / gradients / TS logic: reference `palette.*` directly.
 * - `cc` / `shell` above keep literal class strings because Tailwind's
 *   content scanner and the test suite both require literal class names.
 *   `tokens.test.ts` asserts those strings contain their palette values.
 * - No other file in command-center may contain a raw hex literal.
 * - Alpha-composited rgba() derivatives (mesh washes, glows) stay inline at
 *   the usage site; stock Tailwind colors and the `white` / `transparent`
 *   keywords need no token.
 */
export const palette = {
  brand: {
    DEFAULT: "#4438E8",
    strong: "#372CD1",
    deep: "#3525B8",
    deeper: "#1F06AC",
    bright: "#5146E5",
    band: "#2B13CF",
    soft: "#F0EDFF",
    mist: "#EDEAFF",
    pale: "#E3E1FA",
    line: "#D8D7FA",
    lineStrong: "#C9C7FA",
  },
  ink: {
    DEFAULT: "#17191F",
    soft: "#343844",
    muted: "#707582",
    tertiary: "#667085",
    steel: "#526071",
    faint: "#98A2B3",
    ghost: "#D0D5DD",
  },
  line: {
    DEFAULT: "#E7E9EF",
    soft: "#EEF0F4",
    strong: "#D9DCE5",
  },
  success: {
    DEFAULT: "#067647",
    bright: "#12B76A",
    soft: "#ECFDF3",
    line: "#ABEFC6",
  },
  danger: {
    DEFAULT: "#B42318",
    strong: "#DC2626",
    deep: "#991B1B",
    deeper: "#7F1D1D",
    limited: "#9C2B25",
    soft: "#FEF2F2",
    line: "#FECACA",
  },
  warning: {
    DEFAULT: "#92400E",
    strong: "#D97706",
    soft: "#FFFBEB",
    line: "#FDE68A",
    lineStrong: "#F5D68B",
  },
  info: {
    DEFAULT: "#2B59C3",
    bright: "#4777F5",
    soft: "#EDF4FF",
    line: "#D6E4FF",
  },
  band: {
    bg: "#17152F",
    deep: "#241A63",
    text: "#EDEAFF",
    body: "#D9D4EC",
    faint: "#A9A3C7",
    accent: "#C9C2FF",
    spark: "#D9D4FF",
  },
  severity: {
    critical: { base: "#E5484D", deep: "#A12A22", softBg: "#FFF5F4", border: "#F3C7C3" },
    high: { base: "#F07832", deep: "#9A4A12", softBg: "#FFF6F0", border: "#F5D3B8" },
    medium: { base: "#E5A126", deep: "#925B13", softBg: "#FFFDF4", border: "#F2DDB8" },
    low: { base: "#6475E8", deep: "#39449F", softBg: "#F4F6FF", border: "#D8D7FA" },
  },
  deck: {
    ghost: "#B4B2C0",
    criticalGlyph: "#D9383E",
    mediumGlyph: "#B47409",
    glyphMuted: "#A5A3B2",
    dotEmpty: "#C9C8D4",
  },
  signal: {
    stale: "#DC6803",
    failed: "#D92D20",
  },
  /**
   * Composition-ring arcs, one fixed colour per severity.
   *
   * The merchant pinned this mapping and it is a product decision, not a
   * theme choice:
   *   High   → red
   *   Medium → grey
   *   Low    → "our blue" (the brand violet-blue, #2A14B4)
   *
   * Critical rides a deeper red than High — same family, strictly worse — and
   * never borrows the blue reserved for Low. Colour is assigned per *category*
   * and never re-assigned by rank: a slice that changed colour as it overtook
   * another would be unreadable across renders.
   *
   * These sit here rather than in the component because raw hex outside this
   * file is forbidden (tokens.test.ts asserts it), and correctly so.
   */
  arc: {
    critical: "#93000A",
    high: "#BA1A1A",
    medium: "#8C8C93",
    low: "#2A14B4",
    fallback: "#8C8C93",
  },
  surface: {
    workspace: "#F4F5F8",
    subtle: "#F8F9FB",
    wash: "#F4F6FA",
    veil: "#F5F7FF",
    skeleton: "#EEF0F6",
    panel: "#FFFFFF",
  },
  connected: "#5E8E3E",
  gradient: {
    cta: "linear-gradient(135deg, #5146E5 0%, #3525B8 55%, #1F06AC 100%)",
    band: "radial-gradient(360px 140px at 12% -40px, rgba(120, 110, 255, 0.5), transparent 65%), linear-gradient(118deg, #17152F 0%, #241A63 55%, #2B13CF 130%)",
    orb: "radial-gradient(circle at 30% 24%, #FFFFFF 0%, #FFFFFF 48%, #F5F4F9 84%, #ECEBF3 100%)",
  },
} as const;

/**
 * `pulse` — the Stage 8 working layer (see MASTER Stage 8 addendum).
 *
 * Why it exists: the Drive reference set `dc.surface` to a hairline border plus
 * a shadowless white card on *every* panel, which made eleven equal-weight
 * boxes. The dashboard-design skill's critique of that shape is exact — "a
 * screen that shows everything with equal weight passes step 1 and fails step
 * 2": the eye needs somewhere to land.
 *
 * So this layer keeps the same colour roles but changes their *weight*:
 *
 * - one elevation only (`pulse.raised`) and it is reserved for the panels the
 *   reader must work in; everything else rides the canvas as a `pulse.band` or
 *   a bare `pulse.rule` divider;
 * - two type steps instead of five (`pulse.numeral`, `pulse.stat`);
 * - 14px remains the base (the skill's density consensus), with 13px for
 *   dense table sub-lines;
 * - muted text must clear 4.5:1 on both `surface` and `surface-lowest`.
 */
export const pulse = {
  /** Page canvas: the quiet neutral the cards sit on, wider than the card grid. */
  page: "mx-auto w-full min-w-0 max-w-[1440px] space-y-4 overflow-x-clip pb-16",
  /** Working surface — the only element allowed a shadow, and only two panels use it. */
  raised:
    "min-w-0 rounded-lg border border-dc-outline-variant bg-dc-surface-lowest shadow-[0_1px_2px_rgb(0_0_0_/_0.04),0_1px_1px_rgb(0_0_0_/_0.02)]",
  /** Reporting surface — a bordered panel with no shadow (the default). */
  flat: "min-w-0 rounded-lg border border-dc-outline-variant bg-dc-surface-lowest",
  /** Grouping band — no border, no shadow; a fill only. */
  band: "min-w-0 rounded-lg bg-dc-surface-low",
  /** Section head: label + optional control, one line, hairline beneath. */
  head: "flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-dc-surface-high px-4 sm:px-5",
  /** The page's single largest type step (headline figure). */
  numeral:
    "font-display text-[30px] font-semibold leading-none tracking-[-0.03em] tabular-nums text-dc-on-surface",
  /** Secondary figures (KPI tile values). */
  stat: "font-display text-[20px] font-medium leading-none tracking-[-0.02em] tabular-nums text-dc-on-surface",
  /** One- or two-word baseline that sits beside a figure. */
  baseline: "text-[11.5px] leading-4 tabular-nums text-dc-on-surface-variant",
  /** Eyebrow / column label. */
  eyebrow:
    "text-[10px] font-medium uppercase leading-4 tracking-[0.09em] text-dc-on-surface-variant/80",
  /** Dense row cell copy (13px is accepted for dense tables per the skill). */
  cell: "text-[12.5px] leading-5 text-dc-on-surface",
  /** Secondary row copy. */
  cellMuted: "text-[12px] leading-5 text-dc-on-surface-variant",
  /** Hairline used to divide rows without a full card. */
  rule: "border-dc-surface-high",
  /** Selected entity: soft tint + inset ring (never an underline or left edge). */
  selected: "rounded-md bg-dc-primary/[0.06] ring-1 ring-inset ring-dc-primary/20",
  /**
   * Attention treatment. Reserved for what the reader must act on — never for
   * "good news", never decorative.
   */
  attention:
    "rounded-md border border-dc-warning-container bg-dc-warning-container/50 text-dc-on-warning-container",
} as const;

/**
 * Drive reference role set ("Modern SaaS UI Redesign", light/dark pair).
 *
 * The design asset ships a Material 3 token table: primary/secondary/tertiary
 * ramps, five surface-container steps, outline roles, and semantic status
 * containers. Those are the structural colours of the rebuilt Command Center:
 * cards sit on `surface-container-lowest` inside the `surface` canvas, chips
 * use the status containers, and dividers use `outline-variant`.
 *
 * Adaptations: the asset's headline face (Alata) is not added — Instrument Sans
 * remains UI/body and DM Sans remains the display face for headings and
 * numerals. The asset's mono face (Source Code Pro) IS loaded, because ranks,
 * counts, resource ids and store domains are a signature of the reference
 * layout. Everything else is 1:1.
 */
export const design = {
  light: {
    primary: "#2A14B4",
    "on-primary": "#FFFFFF",
    "primary-container": "#4338CA",
    "on-primary-container": "#C1BEFF",
    secondary: "#5A5893",
    "on-secondary": "#FFFFFF",
    "secondary-container": "#E3DFFF",
    "on-secondary-container": "#2C2961",
    tertiary: "#692400",
    "on-tertiary": "#FFFFFF",
    "tertiary-container": "#FFDBCD",
    "on-tertiary-container": "#591D00",
    error: "#BA1A1A",
    "on-error": "#FFFFFF",
    "error-container": "#FFDAD6",
    "on-error-container": "#93000A",
    background: "#FCF8FF",
    "on-background": "#1B1B23",
    surface: "#FCF8FF",
    "surface-dim": "#DCD8E4",
    "surface-bright": "#FFFFFF",
    "surface-lowest": "#FFFFFF",
    "surface-low": "#F6F2FE",
    "surface-container": "#F0ECF8",
    "surface-high": "#EAE6F3",
    "surface-highest": "#E4E1ED",
    "on-surface": "#1B1B23",
    "surface-variant": "#E4E0F3",
    "on-surface-variant": "#464554",
    outline: "#777586",
    "outline-variant": "#C7C4D7",
    success: "#0E7C47",
    "on-success": "#FFFFFF",
    "success-container": "#D1FAE5",
    "on-success-container": "#065F46",
    warning: "#9A5B00",
    "on-warning": "#FFFFFF",
    "warning-container": "#FEF3C7",
    "on-warning-container": "#78350F",
    info: "#1D4ED8",
    "on-info": "#FFFFFF",
    "info-container": "#DBEAFE",
    "on-info-container": "#1E40AF",
    /**
     * Chart strokes are intentionally theme-invariant in the reference: the
     * signal line is the light primary violet on both canvases and event
     * markers keep status hues so the chart reads the same in either theme.
     */
    "chart-line": "#2A14B4",
    "chart-area": "#E3DFFF",
    "chart-grid": "#E4E1ED",
    "chart-axis": "#777586",
  },
  dark: {
    primary: "#C3C0FF",
    "on-primary": "#1F00A4",
    "primary-container": "#4338CA",
    "on-primary-container": "#C1BEFF",
    secondary: "#C3C0FF",
    "on-secondary": "#2C2961",
    "secondary-container": "#42407A",
    "on-secondary-container": "#E3DFFF",
    tertiary: "#FFB597",
    "on-tertiary": "#591D00",
    "tertiary-container": "#8F3400",
    "on-tertiary-container": "#FFDBCD",
    error: "#FFB4AB",
    "on-error": "#690005",
    "error-container": "#93000A",
    "on-error-container": "#FFDAD6",
    background: "#13121B",
    "on-background": "#E4E1ED",
    surface: "#13121B",
    "surface-dim": "#0E0D15",
    "surface-bright": "#393842",
    "surface-lowest": "#0E0D15",
    "surface-low": "#1B1B23",
    "surface-container": "#1F1F27",
    "surface-high": "#2A2932",
    "surface-highest": "#35343D",
    "on-surface": "#E4E1ED",
    "surface-variant": "#464554",
    "on-surface-variant": "#C7C4D7",
    outline: "#918FA0",
    "outline-variant": "#464554",
    success: "#4ADE80",
    "on-success": "#052E16",
    "success-container": "#14532D",
    "on-success-container": "#BBF7D0",
    warning: "#FBBF24",
    "on-warning": "#451A03",
    "warning-container": "#78350F",
    "on-warning-container": "#FEF3C7",
    info: "#93C5FD",
    "on-info": "#172554",
    "info-container": "#1E3A8A",
    "on-info-container": "#DBEAFE",
    "chart-line": "#C3C0FF",
    "chart-area": "#4338CA",
    "chart-grid": "#2A2932",
    "chart-axis": "#918FA0",
  },
} as const;

export type DesignMode = keyof typeof design;

/**
 * Reusable structural recipes for the Drive-matched rebuild.
 *
 * These are literal class strings for the same reason `cc` is: the Tailwind
 * scanner has to see them and tests assert the surface treatment. They only
 * reference `dc-*` utilities, so both themes are handled by CSS variables.
 */
export const dc = {
  /** Page canvas + section rhythm (24px design spacing between sections). */
  page: "mx-auto w-full min-w-0 max-w-[1360px] space-y-6 pb-14",
  /** Level-1 surface: the white/raised card the reference uses everywhere. */
  surface: "min-w-0 rounded-xl border border-dc-outline-variant bg-dc-surface-lowest",
  /** Level-2 inset: chip rows, disclosure bodies, sync rows. */
  inset: "min-w-0 rounded-lg border border-dc-outline-variant bg-dc-surface-low",
  /** Section header inside a surface (title + optional aside), matching px-5 py-4. */
  header: "flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6",
  /** Monospace meta token (rank, counts, domains, resource ids). */
  mono: "font-mono text-[11px] font-medium tabular-nums tracking-[-0.01em]",
  /** Uppercase label token (KPI captions, panel eyebrows). */
  label: "text-[11px] font-semibold uppercase leading-4 tracking-[0.08em]",
  /** Section title token (title-lg in the reference: 18/24 semibold). */
  title: "font-display text-[17px] font-bold leading-6 tracking-[-0.02em] text-dc-on-surface",
  /** Section subtitle / supporting copy. */
  subtitle: "text-[12.5px] leading-5 text-dc-on-surface-variant",
  /** Status/severity chip shell; pair with a container colour. */
  chip: "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-semibold leading-4",
  /** Primary action (Ask Rev / Rev Intel): brand violet, 36px tall. */
  primary: "inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-brand px-3.5 text-[12px] font-semibold text-white transition-colors hover:bg-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55",
  /** Secondary action (Inspect / Refresh): hairline on the raised surface. */
  secondary: "inline-flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border border-dc-outline-variant bg-dc-surface-lowest px-3 text-[12px] font-semibold text-dc-on-surface transition-colors hover:bg-dc-surface-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-55",
  /** Quiet inline action (Read full briefing, Investigate event). */
  quiet: "inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded text-[12px] font-semibold text-brand transition-colors hover:text-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2",
  /** Keyboard focus, matching the design's focus-visible ring on dc-primary. */
  focus: "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2",
  /** Hairline divider used by every divided list. */
  divider: "border-dc-surface-high",
} as const;

// ── Theme variable plumbing ─────────────────────────────────────────────────

/**
 * The colour roles that switch with the workspace theme. Tailwind's palette
 * utilities (`text-ink`, `bg-brand-soft`, `border-line`, …) read these as CSS
 * variables, so one class works in light and dark and every variant (hover,
 * opacity modifiers) follows the theme with no per-component `dark:` classes.
 */
type ThemeRoles = {
  brand: Record<keyof typeof palette.brand, string>;
  ink: Record<keyof typeof palette.ink, string>;
  line: Record<keyof typeof palette.line, string>;
  success: Record<keyof typeof palette.success, string>;
  danger: Record<keyof typeof palette.danger, string>;
  warning: Record<keyof typeof palette.warning, string>;
  info: Record<keyof typeof palette.info, string>;
  band: { text: string; body: string; faint: string; accent: string; bg: string };
  severity: Record<keyof typeof palette.severity, string>;
  severitySoft: Record<keyof typeof palette.severity, string>;
  severityBorder: Record<keyof typeof palette.severity, string>;
  deck: Record<keyof typeof palette.deck, string>;
  surface: Record<keyof typeof palette.surface, string>;
  connected: string;
};

const lightRoles: ThemeRoles = {
  brand: palette.brand,
  ink: palette.ink,
  line: palette.line,
  success: palette.success,
  danger: palette.danger,
  warning: palette.warning,
  info: palette.info,
  band: palette.band,
  severity: {
    critical: palette.severity.critical.base,
    high: palette.severity.high.base,
    medium: palette.severity.medium.base,
    low: palette.severity.low.base,
  },
  severitySoft: {
    critical: palette.severity.critical.softBg,
    high: palette.severity.high.softBg,
    medium: palette.severity.medium.softBg,
    low: palette.severity.low.softBg,
  },
  severityBorder: {
    critical: palette.severity.critical.border,
    high: palette.severity.high.border,
    medium: palette.severity.medium.border,
    low: palette.severity.low.border,
  },
  deck: palette.deck,
  surface: palette.surface,
  connected: palette.connected,
};

/**
 * Dark workspace: neutral pure black, never navy. Canvas #000, panels #0D0D0D,
 * hairlines #262626. Brand and status hues are lifted so text keeps WCAG AA
 * contrast on black; their washes are deep, low-chroma tints.
 */
export const paletteDark: ThemeRoles = {
  brand: {
    DEFAULT: "#6F66FF",
    strong: "#5A51F2",
    deep: "#A9A3FF",
    deeper: "#B9B3FF",
    bright: "#7D75FF",
    band: "#8E87FF",
    soft: "#16142B",
    mist: "#18162F",
    pale: "#201D3D",
    line: "#2D2A52",
    lineStrong: "#3A3666",
  },
  ink: {
    DEFAULT: "#F5F5F5",
    soft: "#D4D4D4",
    muted: "#A3A3A3",
    tertiary: "#A1A1A1",
    steel: "#ABABAB",
    faint: "#7A7A7A",
    ghost: "#404040",
  },
  line: {
    DEFAULT: "#262626",
    soft: "#1F1F1F",
    strong: "#333333",
  },
  success: {
    DEFAULT: "#4ADE80",
    bright: "#22C55E",
    soft: "#0A1D12",
    line: "#14532D",
  },
  danger: {
    DEFAULT: "#F87171",
    strong: "#EF4444",
    deep: "#FCA5A5",
    deeper: "#FECACA",
    limited: "#F87171",
    soft: "#240C0C",
    line: "#5F1D1D",
  },
  warning: {
    DEFAULT: "#FBBF24",
    strong: "#F59E0B",
    soft: "#1F1806",
    line: "#5A420F",
    lineStrong: "#6B4F12",
  },
  info: {
    DEFAULT: "#8AAEFF",
    bright: "#7DA2FF",
    soft: "#0C1424",
    line: "#1E3766",
  },
  // The dark gradient band keeps its colours; only the overlay scrim
  // (band.bg) turns neutral black so dialogs never dim to navy.
  band: { ...palette.band, bg: "#000000" },
  severity: lightRoles.severity,
  severitySoft: { critical: "#1F0B0B", high: "#1F1108", medium: "#1D1607", low: "#11132A" },
  severityBorder: { critical: "#5C2220", high: "#5A3416", medium: "#574116", low: "#2D2A52" },
  deck: {
    ghost: "#525252",
    criticalGlyph: "#F26B6F",
    mediumGlyph: "#E5A126",
    glyphMuted: "#5C5C5C",
    dotEmpty: "#3A3A3A",
  },
  surface: {
    workspace: "#000000",
    subtle: "#0A0A0A",
    wash: "#0D0D0D",
    veil: "#0F0F12",
    skeleton: "#1A1A1A",
    panel: "#0D0D0D",
  },
  connected: "#86C063",
};

/** "#RRGGBB" to the "r g b" channel triple Tailwind's <alpha-value> expects. */
export function hexChannels(hex: string): string {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)).join(" ");
}

/** CSS custom property name for a palette role, e.g. ("ink","muted") -> "--rv-ink-muted". */
export function roleVar(group: string, key = "DEFAULT"): string {
  return key === "DEFAULT" ? `--rv-${group}` : `--rv-${group}-${key}`;
}

/** CSS custom property name for a design role, e.g. ("surface-low") -> "--dc-surface-low". */
export function designVar(key: string): string {
  return `--dc-${key}`;
}

/** Every theme role as a CSS custom property declaration map. */
export function paletteVars(roles: ThemeRoles = lightRoles): Record<string, string> {
  const vars: Record<string, string> = {};
  const groups = ["brand", "ink", "line", "success", "danger", "warning", "info", "band", "severity", "severitySoft", "severityBorder", "deck", "surface"] as const;
  for (const group of groups) {
    for (const [key, hex] of Object.entries(roles[group])) vars[roleVar(group, key)] = hexChannels(hex);
  }
  vars[roleVar("connected")] = hexChannels(roles.connected);
  return vars;
}

/** The Drive reference role set as `--dc-*` declarations for one theme. */
export function designVars(mode: DesignMode = "light"): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [key, hex] of Object.entries(design[mode])) vars[designVar(key)] = hexChannels(hex);
  return vars;
}

/** Gradients that switch with the theme, exposed as --rv-gradient-* variables. */
export const gradientVars = {
  light: { "--rv-gradient-orb": palette.gradient.orb },
  dark: { "--rv-gradient-orb": "radial-gradient(circle at 30% 24%, #2A2A2A 0%, #1A1A1A 52%, #111111 100%)" },
} as const;

/** Theme-following colour for inline styles: rgb(var(--rv-…)). */
export function roleColor(group: string, key = "DEFAULT", alpha?: number): string {
  return alpha === undefined ? `rgb(var(${roleVar(group, key)}))` : `rgb(var(${roleVar(group, key)}) / ${alpha})`;
}

/** Theme-following design colour for inline styles: rgb(var(--dc-…)). */
export function designColor(key: string, alpha?: number): string {
  return alpha === undefined ? `rgb(var(${designVar(key)}))` : `rgb(var(${designVar(key)}) / ${alpha})`;
}

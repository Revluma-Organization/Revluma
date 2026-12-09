/**
 * Semantic design tokens for Rev surfaces (ChatGPT-UI study §4/§9: a token
 * layer instead of scattered literals). Values mirror the palette the Rev
 * components already shipped with, so adopting tokens is a refactor with no
 * visual change — but every new surface (code blocks, citation previews,
 * table toolbars, the jump-to-latest pill) now draws from one source of
 * truth per tone instead of inventing hex codes.
 *
 * Deliberately a TS module rather than CSS variables: Rev components receive
 * `tone`/`dark` as props (they render inside hosts that may not carry the
 * dashboard theme class), so tokens must resolve from the prop, not the
 * cascade.
 */

export type RevTone = "light" | "dark";

export interface RevTokens {
  /** Primary text. */
  strong: string;
  /** Body/prose text. */
  body: string;
  /** Secondary text: labels, metadata, disclaimers. */
  muted: string;
  /** Hairline borders and table rules. */
  border: string;
  /** Raised surface (cards, disclosures, headers). */
  surface: string;
  /** Floating surface (hover previews, pills) — opaque, above content. */
  overlay: string;
  /** Brand accent (used sparingly — state confirmation and primary actions). */
  accent: string;
  /** Accent-toned foreground for chips/links on `accentSoft`. */
  accentFg: string;
  /** Soft accent background for chips and markers. */
  accentSoft: string;
  /** Chip border. */
  accentBorder: string;
  /** Inline code background. */
  inlineCodeBg: string;
  /** Code block background. */
  codeBg: string;
  /** Code block header bar background. */
  codeHeaderBg: string;
  /** Code block foreground. */
  codeFg: string;
  /** Table head background. */
  tableHeadBg: string;
  /** Elevation shadow for floating surfaces. */
  shadow: string;
}

// ChatGPT design-system values (docs/rev-intell-chatgpt-ui-study.md, from
// @openai/apps-sdk-ui variables-*.css): neutral gray text and hairlines, blue
// only for data and links. Dark keeps the dashboard's pure-black canvas.
const DARK: RevTokens = {
  strong: "#FFFFFF",
  body: "#FFFFFF",
  muted: "#AFAFAF",
  border: "rgba(255,255,255,0.12)",
  surface: "rgba(255,255,255,0.04)",
  overlay: "#1F1F1F",
  accent: "#339CFF",
  accentFg: "#66B5FF",
  accentSoft: "rgba(51,156,255,0.14)",
  accentBorder: "rgba(51,156,255,0.32)",
  inlineCodeBg: "rgba(255,255,255,0.10)",
  codeBg: "#101010",
  codeHeaderBg: "transparent",
  codeFg: "#FFFFFF",
  tableHeadBg: "transparent",
  shadow: "0 0 0 1px rgba(255,255,255,0.10), 0 8px 16px -4px rgba(0,0,0,0.5)",
};

const LIGHT: RevTokens = {
  strong: "#0D0D0D",
  body: "#0D0D0D",
  muted: "#5D5D5D",
  border: "rgba(13,13,13,0.10)",
  surface: "#F9F9F9",
  overlay: "#FFFFFF",
  accent: "#0169CC",
  accentFg: "#0169CC",
  accentSoft: "rgba(1,105,204,0.08)",
  accentBorder: "rgba(1,105,204,0.22)",
  inlineCodeBg: "rgba(13,13,13,0.04)",
  codeBg: "#FCFCFC",
  codeHeaderBg: "transparent",
  codeFg: "#0D0D0D",
  tableHeadBg: "transparent",
  shadow: "0 0 0 1px rgba(0,0,0,0.08), 0 8px 16px -4px rgba(0,0,0,0.12)",
};

export function revTokens(tone: RevTone): RevTokens {
  return tone === "dark" ? DARK : LIGHT;
}

export default revTokens;

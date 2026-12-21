/** Revluma landing — design tokens.
 *  Layout and rhythm follow the approved hero reference; the accent is
 *  Revluma's deep indigo (shared with the app) instead of the reference green. */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Instrument Sans Variable"', "system-ui", "sans-serif"],
        // Rebuild 2026-12: editorial display serif and a mono for figures,
        // evidence labels and indices.
        display: ['"Instrument Serif"', "Georgia", '"Times New Roman"', "serif"],
        mono: ['"JetBrains Mono Variable"', "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        // Headlines and titles: Schibsted Grotesk. The fallback metrics are
        // close enough that the swap on first load barely moves the layout.
        headline: ['"Schibsted Grotesk Variable"', '"Schibsted Grotesk"', '"Helvetica Neue"', "Arial", "system-ui", "sans-serif"],
      },
      colors: {
        canvas: "#FBFAF8",
        ink: { DEFAULT: "#0C0A1D", soft: "#3F3D4E", muted: "#6E6C7A", faint: "#A3A1AE" },
        line: "#E8E6E1",
        // Rebuild 2026-12 ("evidence ledger"): warm paper, deep night, one
        // violet accent, and the four evidence grades Rev uses.
        paper: { DEFAULT: "#F5F3EE", deep: "#ECE8DF", card: "#FFFDF9" },
        night: { DEFAULT: "#0E0D14", soft: "#17161F", raised: "#1F1E29" },
        rule: { DEFAULT: "#DCD7CB", soft: "#E8E4DA" },
        accent: { DEFAULT: "#2B13CF", hover: "#1F06AC", bright: "#A79DFF", wash: "#ECE9FF" },
        grade: { verified: "#0B7A4B", calc: "#2453B8", hypo: "#9A5800", unknown: "#5F5D68" },
        leak: { DEFAULT: "#C2372C", wash: "#FBEDEA" },
        indigo: { deep: "#1F06AC", brand: "#2B13CF", light: "#7460FF", wash: "#EEEBFF" },
      },
      maxWidth: { page: "1240px" },
      boxShadow: {
        float: "0 18px 40px -18px rgba(12,10,29,0.28), 0 2px 6px rgba(12,10,29,0.06)",
      },
    },
  },
  plugins: [],
};

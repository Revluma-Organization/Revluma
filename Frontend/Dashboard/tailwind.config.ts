import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";
import plugin from "tailwindcss/plugin";
import { design, designVars, gradientVars, palette, paletteDark, paletteVars, roleVar } from "./src/components/command-center/tokens";

// Palette utilities resolve through CSS variables (light on :root, dark on
// .dark), so `text-ink`, `bg-brand-soft/50`, `hover:bg-subtle` … follow the
// workspace theme. Values still come only from `palette` / `paletteDark`.
const role = (group: string, key = "DEFAULT") => `rgb(var(${roleVar(group, key)}) / <alpha-value>)`;
const roles = <T extends Record<string, string>>(group: string, values: T) =>
  Object.fromEntries(Object.keys(values).map((key) => [key, role(group, key)])) as Record<keyof T, string>;
// Design-reference roles (Drive asset) resolve through --dc-* variables written
// by the Tailwind base layer below, so `bg-dc-surface-lowest` themes itself.
const dc = (key: string) => `rgb(var(--dc-${key}) / <alpha-value>)`;
const designRoles = (mode: keyof typeof design) =>
  Object.fromEntries(Object.keys(design[mode]).map((key) => [key, dc(key)])) as Record<string, string>;

export default {
  darkMode: ["class"],
  content: ["./pages/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./app/**/*.{ts,tsx}", "./src/**/*.{ts,tsx}"],
  prefix: "",
  theme: {
    container: { center: true, padding: "2rem", screens: { "2xl": "1400px" } },
    extend: {
      fontFamily: {
        sans: ['"Instrument Sans"', "system-ui", "sans-serif"],
        // Drive reference: mono for ranks, counts, resource ids and domains.
        mono: ['"Source Code Pro"', "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        serif: ['"Instrument Serif"', "serif"],
        display: ['"DM Sans"', "system-ui", "sans-serif"],
      },
      colors: {
        border: "hsl(var(--border-soft) / 0.07)",
        "border-md": "hsl(var(--border-soft) / 0.12)",
        "border-hv": "hsl(var(--border-soft) / 0.20)",
        input: "hsl(var(--border-soft) / 0.07)",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--bg))",
        foreground: "hsl(var(--t1))",

                bg: {
          DEFAULT: "hsl(var(--bg))",
          2: "hsl(var(--bg-2))",
          3: "hsl(var(--bg-3))",
          4: "hsl(var(--bg-4))",
          5: "hsl(var(--bg-5))",
          sidebar: "hsl(var(--sidebar-bg))",
          notif: "hsl(var(--notif-bg))",
        },
        t1: "hsl(var(--t1))",
        t2: "hsl(var(--t2))",
        t3: "hsl(var(--t3))",
        t4: "hsl(var(--t4))",
        glass: "hsl(var(--glass))",

        primary: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
          glow: "hsl(var(--accent-2))",
        },
        secondary: {
          DEFAULT: "hsl(var(--bg-3))",
          foreground: "hsl(var(--t1))",
        },
        destructive: {
          DEFAULT: "hsl(var(--red))",
          foreground: "hsl(0 0% 100%)",
        },
        muted: {
          DEFAULT: "hsl(var(--bg-3))",
          foreground: "hsl(var(--t2))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--notif-bg))",
          foreground: "hsl(var(--t1))",
        },
        card: {
          DEFAULT: "hsl(var(--bg-2))",
          foreground: "hsl(var(--t1))",
        },
        // Status tokens
        green: "hsl(var(--green))",
        amber: "hsl(var(--amber))",
        red: "hsl(var(--red))",
        blue: "hsl(var(--blue))",
        purple: "hsl(var(--purple))",
        // Revluma Master tokens (design-system/revluma/MASTER.md).
        // Values come from `palette` by import — never duplicate a hex here.
        brand: roles("brand", palette.brand),
        ink: roles("ink", palette.ink),
        line: roles("line", palette.line),
        success: roles("success", palette.success),
        danger: roles("danger", palette.danger),
        warning: roles("warning", palette.warning),
        info: roles("info", palette.info),
        band: {
          DEFAULT: role("band", "text"),
          body: role("band", "body"),
          faint: role("band", "faint"),
          accent: role("band", "accent"),
        },
        severity: {
          critical: role("severity", "critical"),
          high: role("severity", "high"),
          medium: role("severity", "medium"),
          low: role("severity", "low"),
        },
        deck: { ghost: role("deck", "ghost") },
        workspace: role("surface", "workspace"),
        subtle: role("surface", "subtle"),
        wash: role("surface", "wash"),
        veil: role("surface", "veil"),
        skeleton: role("surface", "skeleton"),
        panel: role("surface", "panel"),
        scrim: role("band", "bg"),
        connected: role("connected"),
        // Drive reference ("Modern SaaS UI Redesign") role palette.
        dc: designRoles("light"),
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 4px)",
        sm: "calc(var(--radius) - 6px)",
      },
      keyframes: {
        "accordion-down": { from: { height: "0" }, to: { height: "var(--radix-accordion-content-height)" } },
        "accordion-up":   { from: { height: "var(--radix-accordion-content-height)" }, to: { height: "0" } },
        "fade-up":        { from: { opacity: "0", transform: "translateY(8px)" }, to: { opacity: "1", transform: "translateY(0)" } },
        // Ring entrance: each arc starts rotated a full turn back and sweeps
        // forward into place, so the donut resolves clockwise around the hub.
        //
        // This animates `stroke-dashoffset`, NOT `stroke-dasharray`. An
        // earlier version animated the dash array and tried to end at
        // `inherit` — that is not a valid interpolation target, so the browser
        // dropped the animation and the computed dash became `none`, which
        // rendered the whole ring as one flat track. The offset approach
        // leaves the per-slice dash geometry untouched (it is set inline) and
        // only slides it, which is what the sweep actually is.
        "ring-draw":      { from: { strokeDashoffset: "var(--ring-circumference)" } },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up":   "accordion-up 0.2s ease-out",
        "fade-up":        "fade-up 0.32s cubic-bezier(0.4,0,0.2,1) both",
      },
      boxShadow: {
        elegant: "0 12px 48px hsl(0 0% 0% / 0.18), 0 4px 14px hsl(0 0% 0% / 0.10)",
        glow: "0 0 24px hsl(var(--accent) / 0.25)",
      },
    },
  },
  plugins: [
    tailwindcssAnimate,
    plugin(({ addBase }) => {
      addBase({
        ":root": { ...paletteVars(), ...gradientVars.light, ...designVars("light") },
        ".dark": { ...paletteVars(paletteDark), ...gradientVars.dark, ...designVars("dark") },
      });
    }),
  ],
} satisfies Config;

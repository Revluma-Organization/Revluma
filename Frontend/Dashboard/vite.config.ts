import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { serveAuthPagesInDev } from "./dev/serveAuthPagesInDev";

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  base: "/dashboard/",
  // Which build a merchant is on, for activity and error reports.
  define: {
    "import.meta.env.VITE_RELEASE": JSON.stringify(
      (process.env.VITE_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA || "dev").slice(0, 12),
    ),
    // Exposed to the client bundle by Vite's own `import.meta.env` handling
    // only when the variable is prefixed VITE_. Sentry reads it in release
    // tagging, so declare it here to keep the two in step.
    "import.meta.env.VITE_SENTRY_RELEASE": JSON.stringify(process.env.VITE_SENTRY_RELEASE || ""),
  },
  server: {
    host: "::",
    port: 8080,
    // Arena/E2B live previews proxy through {port}-{sandbox}.e2b.app.
    allowedHosts: [".e2b.app"],
    hmr: {
      overlay: false,
    },
  },
  plugins: [serveAuthPagesInDev(), react(), mode === "development" && componentTagger()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
  },
}));

import { defineConfig, type Plugin } from "vite";
import { existsSync, readdirSync, rmSync } from "node:fs";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import { serveAuthPagesInDev } from "./dev/serveAuthPagesInDev";
import { sentryVitePlugin } from "@sentry/vite-plugin";

/**
 * Source maps, without shipping them.
 *
 * A production React stack trace points at `index-Brcdg1ep.js:412:8891`, which
 * says which build failed and nothing about where in the source it broke. The
 * plugin uploads the maps and then deletes them from the bundle, so Sentry can
 * symbolicate and the browser never receives retailer-readable source.
 *
 * Only active when SENTRY_AUTH_TOKEN is present. A missing token must degrade
 * to "stack traces are minified", never to a failed build: CI, previews and a
 * fresh clone all build without one.
 */
/**
 * Delete source maps from the build output, unconditionally.
 *
 * The Sentry plugin only removes maps after a successful upload. When the
 * upload fails — a bad token, a revoked one, a network blip — it leaves them
 * on disk, and on Vercel `dist/` is what gets published. That would serve
 * human-readable source for a dashboard showing merchant revenue to anyone
 * who asks for the `.map`.
 *
 * This runs after the upload (it must be the last plugin, since `closeBundle`
 * hooks run in array order) and removes them either way. The cost of a failed
 * upload becomes "stack traces stay minified", which is the status quo before
 * this integration existed. The cost of leaking is not recoverable.
 */
function stripSourceMaps(): Plugin {
  let resolvedOutDir = "";
  return {
    name: "revluma-strip-sourcemaps",
    apply: "build",
    configResolved(config) {
      // Read the real output directory instead of assuming one. Vercel builds
      // with `--outDir ../dashboard` while a local `npm run build` writes to
      // `dist/`, and a hardcoded path silently cleans the wrong folder —
      // which is exactly how a leak survives a test that appears to pass.
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const outDir = resolvedOutDir;
      if (!outDir) return;
      const maps: string[] = [];
      const walk = (dir: string) => {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(full);
          else if (entry.name.endsWith(".map")) maps.push(full);
        }
      };
      walk(outDir);
      for (const map of maps) rmSync(map);
      if (maps.length) {
        // Loud on purpose: a silent deletion is indistinguishable from a
        // successful upload that also deleted them.
        console.warn(
          `[sentry] removed ${maps.length} unshipped source map(s) from ${outDir}. ` +
            `If no upload succeeded above, stack traces will be minified.`,
        );
      }
    },
  };
}

const sentrySourceMaps =
  process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT
    ? [
        sentryVitePlugin({
          org: process.env.SENTRY_ORG,
          project: process.env.SENTRY_PROJECT,
          authToken: process.env.SENTRY_AUTH_TOKEN,
          // Fork F's own region. A EU org needs url: "https://de.sentry.io".
          url: process.env.SENTRY_URL || undefined,
          // "upload" uploads the maps and removes them from the output.
          // The legacy default ("inject") appends a debug-id comment and
          // leaves the maps on disk, which for a dashboard showing revenue
          // means publishing human-readable source to anyone who asks.
          sourcemaps: { assets: "upload" },
          // The plugin is chatty about every file it uploads.
          silent: !process.env.CI,
          telemetry: false,
        }),
      ]
    : [];

function shopifyAppBridgePlugin(): Plugin {
  const apiKey = String(process.env.VITE_SHOPIFY_API_KEY || "").trim();
  return {
    name: "revluma-shopify-app-bridge",
    transformIndexHtml(html) {
      if (!apiKey) return html;
      const escaped = apiKey
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      const tags =
        `  <meta name="shopify-api-key" content="${escaped}" />\n` +
        `  <script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>\n`;
      return html.replace("<meta charset=\"UTF-8\" />", `${tags}  <meta charset="UTF-8" />`);
    },
  };
}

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
  build: {
    // Maps are generated for the upload plugin, then deleted by it. Without
    // SENTRY_AUTH_TOKEN nothing uploads them, so do not emit them at all —
    // readable source must never land in the deployed output.
    sourcemap: Boolean(process.env.SENTRY_AUTH_TOKEN) ? "hidden" : false,
  },
  plugins: [
    serveAuthPagesInDev(),
    shopifyAppBridgePlugin(),
    react(),
    mode === "development" && componentTagger(),
    ...sentrySourceMaps,
    // Must stay last: closeBundle hooks run in array order, so this deletes
    // the maps only after the upload has had its chance.
    stripSourceMaps(),
  ].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
  },
}));

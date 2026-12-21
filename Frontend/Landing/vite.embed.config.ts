import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";

// Builds the homepage and the standalone public pages into Frontend/landing-hero/.
// Entries keep stable names: site.js + site.css for Frontend/index.html,
// waitlist.js for Frontend/waitlist.html and scan.js for Frontend/scan.html.
// Every other asset is content-hashed.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "@": new URL("./src", import.meta.url).pathname } },
  base: "/landing-hero/",
  publicDir: "public",
  build: {
    outDir: "../landing-hero",
    emptyOutDir: true,
    cssCodeSplit: true,
    rollupOptions: {
      input: {
        site: "src/site/main.tsx",
        waitlist: "src/waitlist/main.tsx",
        scan: "src/scan/main.tsx",
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: (asset) =>
          (asset.names ?? []).includes("site.css") ? "site.css" : "assets/[name]-[hash][extname]",
      },
    },
  },
});

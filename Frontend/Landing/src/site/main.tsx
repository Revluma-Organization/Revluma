/**
 * Production entry for the homepage (Frontend/index.html).
 *
 * Built by `npm run build:embed` into Frontend/landing-hero/site.js, with its
 * stylesheet at landing-hero/site.css (linked from index.html so the page
 * paints styled before the script runs). The no-JS / crawler fallback text in
 * #root is replaced when the app mounts.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../App";
import { startSmoothScroll } from "../motion/smoothScroll";
import { enhanceInteractions } from "../motion/interactions";
import "../fonts.css";
import "../index.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  startSmoothScroll();
  enhanceInteractions(document);
}

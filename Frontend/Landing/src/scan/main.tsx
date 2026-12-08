/**
 * Entry for /scan and /scan/<id> (Frontend/scan.html & api/scan/page.js).
 * Built with the homepage embed by `npm run build:embed` into Frontend/landing-hero/scan.js.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import fontCss from "../fonts.css?inline";
import scanCss from "./scan.css?inline";
import { ScanApp } from "./ScanApp";

function addStyle(id: string, css: string) {
  if (document.querySelector(`style[data-${id}]`)) return;
  const style = document.createElement("style");
  style.setAttribute(`data-${id}`, "");
  style.textContent = css;
  document.head.appendChild(style);
}

const host = document.getElementById("revluma-scan");
if (host) {
  addStyle("revluma-fonts", fontCss);
  addStyle("revluma-scan", scanCss);
  createRoot(host).render(
    <StrictMode>
      <ScanApp />
    </StrictMode>,
  );
  host.removeAttribute("data-pending");
}

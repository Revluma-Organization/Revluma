import type { MouseEvent } from "react";

/**
 * Scrolls smoothly to an in-page `#section-id` across Shadow DOM boundaries.
 * Because landing sections mount inside independent shadow roots on
 * Frontend/index.html, clicking `<a href="#live-scan">` inside `#revluma-hero`
 * queries the outer document first and optionally focuses the scanner input.
 */
export function handleSectionLinkClick(href: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (!href.startsWith("#")) return;
    const targetId = href.slice(1);
    const host = document.getElementById(targetId);
    if (!host) return;
    event.preventDefault();
    host.scrollIntoView({ behavior: "smooth", block: "start" });
    if (targetId === "live-scan") {
      window.setTimeout(() => {
        const input = host.shadowRoot?.querySelector<HTMLInputElement>("#scanner-domain-input")
          ?? document.querySelector<HTMLInputElement>("#scanner-domain-input");
        input?.focus({ preventScroll: true });
      }, 320);
    }
  };
}

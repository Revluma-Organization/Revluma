import { useEffect, useRef, useState } from "react";
import { Menu, X } from "lucide-react";
import revlumaIcon from "@/assets/revluma-icon.png";
import { NAV, SIGN_IN_URL } from "./copy";

export function SiteNav() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className={`site-nav ${scrolled || open ? "site-nav--solid" : ""}`}>
      <nav aria-label="Main" className="site-nav__bar">
        <a href="/" className="site-nav__brand" aria-label="Revluma home">
          <img src={revlumaIcon} alt="" width={28} height={28} />
          <span>Revluma</span>
        </a>

        <ul className="site-nav__links">
          {NAV.map((link) => (
            <li key={link.href}>
              <a href={link.href}>{link.label}</a>
            </li>
          ))}
        </ul>

        <div className="site-nav__actions">
          <a href={SIGN_IN_URL} className="site-nav__signin">
            Sign in
          </a>
          <a href="#live-scan" className="btn btn--ink btn--sm">
            Free scan
          </a>
          <button
            ref={toggle}
            type="button"
            className="site-nav__toggle"
            aria-expanded={open}
            aria-controls="site-nav-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
          </button>
        </div>
      </nav>

      <div id="site-nav-menu" className="site-nav__menu" hidden={!open}>
        <ul>
          {NAV.map((link) => (
            <li key={link.href}>
              <a href={link.href} onClick={() => setOpen(false)}>
                {link.label}
              </a>
            </li>
          ))}
          <li>
            <a href={SIGN_IN_URL}>Sign in</a>
          </li>
        </ul>
      </div>
    </header>
  );
}

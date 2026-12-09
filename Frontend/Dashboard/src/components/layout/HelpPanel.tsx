import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import {
  ArrowUpRight, BookOpen, Compass, HelpCircle, LifeBuoy, Mail, MessagesSquare, ShieldCheck, X,
} from "lucide-react";
import { useUI } from "@/store/ui";
import { cn } from "@/lib/utils";

/** The address a merchant reaches a human at; the same one billing and errors use. */
export const SUPPORT_EMAIL = "hello@getrevluma.com";
export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}?subject=Revluma%20help`;

/** Guides that actually exist on the marketing site. */
const GUIDES = [
  {
    title: "How Revluma works",
    description: "The evidence pipeline, from storefront probe to verified fix.",
    href: "https://getrevluma.com/#how-it-works",
    icon: Compass,
  },
  {
    title: "Platform overview",
    description: "What each workspace screen does and when to use it.",
    href: "https://getrevluma.com/#platform",
    icon: BookOpen,
  },
  {
    title: "Frequently asked questions",
    description: "Scopes, data handling, trials and what Rev will never change.",
    href: "https://getrevluma.com/#faq",
    icon: MessagesSquare,
  },
  {
    title: "Privacy & data security",
    description: "What Revluma stores, where it lives and how to remove it.",
    href: "https://getrevluma.com/pages/privacyPolicy#security",
    icon: ShieldCheck,
  },
] as const;

/**
 * Help drawer opened by the Topbar `?` button, the sidebar's "Help & support"
 * item and the command palette. It is the one place a stuck merchant can find
 * the guided tour, the real docs and a human: every action here goes
 * somewhere — no dead buttons.
 */
export function HelpPanel() {
  const { helpOpen, setHelpOpen, startTour, setCmdOpen } = useUI();
  const { pathname } = useLocation();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  const close = () => setHelpOpen(false);

  // Close on Escape and keep Tab inside the drawer while it is open.
  useEffect(() => {
    if (!helpOpen) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.offsetParent !== null || element === document.activeElement);

    closeRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setHelpOpen(false);
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const list = focusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !panelRef.current.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !panelRef.current.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      previousFocus?.focus();
    };
  }, [helpOpen, setHelpOpen]);

  // A drawer that survives navigation would cover the page a link opens.
  // Only an actual route change closes it — the mount run must not, or the
  // drawer would slam shut the instant it opens.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    setHelpOpen(false);
  }, [pathname, setHelpOpen]);

  if (!helpOpen) return null;

  const launchTour = () => {
    setHelpOpen(false);
    startTour();
  };

  return createPortal(
    <>
      <div
        className="fixed inset-0 z-[290] bg-black/45 backdrop-blur-[2px] motion-reduce:backdrop-blur-none"
        onClick={close}
        aria-hidden="true"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-panel-title"
        data-testid="help-panel"
        className="fixed inset-y-0 right-0 z-[300] flex w-full max-w-[400px] flex-col overflow-hidden border-l border-border bg-bg shadow-elegant"
      >
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-bg-3">
              <HelpCircle className="h-4 w-4 text-t1" aria-hidden="true" />
            </span>
            <div>
              <h2 id="help-panel-title" className="text-[0.95rem] font-semibold text-t1">Help &amp; support</h2>
              <p className="mt-0.5 text-[0.76rem] leading-relaxed text-t3">
                Take the tour, read a guide, or write to a human.
              </p>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={close}
            aria-label="Close help"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border text-t2 transition-colors hover:border-border-md hover:text-t1"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <section aria-labelledby="help-start">
            <h3 id="help-start" className="mb-2 text-[0.65rem] font-bold uppercase tracking-[0.13em] text-t4">Start here</h3>
            <button
              type="button"
              onClick={launchTour}
              className="flex w-full items-start gap-3 rounded-xl border border-[hsl(var(--accent)/0.28)] bg-[hsl(var(--accent)/0.08)] px-4 py-3 text-left transition-colors hover:bg-[hsl(var(--accent)/0.12)]"
            >
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[hsl(var(--accent)/0.14)]">
                <Compass className="h-4 w-4 text-[hsl(var(--accent))]" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-[0.86rem] font-semibold text-t1">Take the product tour</span>
                <span className="mt-0.5 block text-[0.76rem] leading-relaxed text-t2">
                  A guided walk through {`the`} sidebar, search, Rev and your first findings.
                </span>
              </span>
            </button>

            <div className="mt-2 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => { setHelpOpen(false); setCmdOpen(true); }}
                className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-bg-2 px-3 text-left text-[0.78rem] font-medium text-t1 transition-colors hover:border-border-md"
              >
                <MessagesSquare className="h-3.5 w-3.5 shrink-0 text-t3" aria-hidden="true" />
                Search everything
              </button>
              <a
                href={SUPPORT_MAILTO}
                className="flex min-h-11 items-center gap-2 rounded-xl border border-border bg-bg-2 px-3 text-left text-[0.78rem] font-medium text-t1 transition-colors hover:border-border-md"
              >
                <Mail className="h-3.5 w-3.5 shrink-0 text-t3" aria-hidden="true" />
                Email support
              </a>
            </div>
          </section>

          <section aria-labelledby="help-guides">
            <h3 id="help-guides" className="mb-2 text-[0.65rem] font-bold uppercase tracking-[0.13em] text-t4">Guides</h3>
            <ul className="space-y-1.5">
              {GUIDES.map(({ title, description, href, icon: Icon }) => (
                <li key={href}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noreferrer"
                    className={cn(
                      "group flex items-start gap-3 rounded-xl border border-transparent px-3 py-2.5 transition-colors",
                      "hover:border-border hover:bg-bg-2",
                    )}
                  >
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-t3" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1 text-[0.83rem] font-medium text-t1">
                        {title}
                        <ArrowUpRight className="h-3 w-3 shrink-0 text-t4 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
                      </span>
                      <span className="mt-0.5 block text-[0.74rem] leading-relaxed text-t3">{description}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="help-contact" className="rounded-xl border border-border bg-bg-2 p-4">
            <h3 id="help-contact" className="flex items-center gap-2 text-[0.83rem] font-semibold text-t1">
              <LifeBuoy className="h-4 w-4 text-t3" aria-hidden="true" />
              Still stuck?
            </h3>
            <p className="mt-1.5 text-[0.76rem] leading-relaxed text-t3">
              Tell us the store and roughly when it happened, and we will look at the same evidence you can see.
            </p>
            <a
              href={SUPPORT_MAILTO}
              className="mt-3 inline-flex items-center gap-1.5 text-[0.78rem] font-semibold text-t1 underline underline-offset-2 hover:text-[hsl(var(--accent))]"
            >
              <Mail className="h-3.5 w-3.5" aria-hidden="true" />
              {SUPPORT_EMAIL}
            </a>
          </section>
        </div>
      </div>
    </>,
    document.body,
  );
}

export default HelpPanel;

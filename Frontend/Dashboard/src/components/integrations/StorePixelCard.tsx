import { useCallback, useEffect, useState } from "react";
import { Activity, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { isSupportMode } from "@/lib/support/supportMode";
import { cn } from "@/lib/utils";

export type PixelState = {
  state: "not_installed" | "awaiting_events" | "active" | "silent" | "failed" | "missing_scope" | "removed" | "unavailable" | string;
  missing_scopes: string[];
  can_connect: boolean;
  /** Why reconnecting cannot help, when that is the case. */
  access_reason?: "app_version_missing_scope" | "consent_withheld" | null;
  enabled_at: string | null;
  last_event_at: string | null;
  last_error: string | null;
  /** Phase 5 health, present once the pixel is installed. */
  health?: PixelHealth | null;
};

export type PixelHealth = {
  status: "healthy" | "healthy_coverage_unmeasured" | "low_coverage" | "silent" | "no_events_after_install" | "awaiting_events" | string;
  coverage: { days: number; pixelSessions: number; shopifySessions: number; ratioPct: number | null; measured: boolean } | null;
  consent: { sessionsWithConsentState: number; marketingSharePct: number } | null;
  coverage_line_pct: number;
  hours_since_last_event: number | null;
};

/**
 * One plain line on how much of the store's traffic the pixel sees, measured
 * against Shopify's own session count. Only shoppers who allow analytics are
 * observed, so a share below 100% is expected; below the line it is flagged.
 */
export function pixelHealthLine(health: PixelHealth | null | undefined): { text: string; warn: boolean } | null {
  if (!health) return null;
  if (health.status === "no_events_after_install") {
    return { text: "No storefront visit has been seen in the 48 hours since it was turned on. Check that the app embed is active in your theme.", warn: true };
  }
  const coverage = health.coverage;
  if (!coverage || coverage.ratioPct === null) return null;
  const nf = new Intl.NumberFormat();
  const share = `Seen in ${coverage.ratioPct}% of Shopify sessions over the last ${coverage.days} ${coverage.days === 1 ? "day" : "days"} (${nf.format(coverage.pixelSessions)} of ${nf.format(coverage.shopifySessions)}).`;
  if (health.status === "low_coverage") {
    return { text: `${share} That is below ${health.coverage_line_pct}%: the pixel may be missing from some pages, or many shoppers decline analytics.`, warn: true };
  }
  if (!coverage.measured) return { text: `${share} More days of traffic are needed before this is judged.`, warn: false };
  return { text: share, warn: false };
}

/**
 * What each state means to a merchant, and what it costs them.
 *
 * The old copy described the mechanism ("Added. Waiting for the first storefront
 * visit"). A merchant does not want the mechanism; they want to know whether
 * Revluma can see their checkout, and what to do if it cannot. `consequence` is
 * the part that was missing entirely: when the pixel is off, Revluma cannot
 * answer the product's headline question, and saying so is the honest way to
 * make the switch worth flipping.
 */
const STATE_COPY: Record<string, { label: string; consequence?: string; tone: "good" | "waiting" | "bad" | "idle" }> = {
  active: {
    label: "Storefront insight is on",
    consequence: "Checkout steps, cart removals and checkout errors are being measured.",
    tone: "good",
  },
  awaiting_events: {
    label: "Turned on — waiting for the first visit",
    consequence: "Open your storefront on any device and your first events appear here within a minute.",
    tone: "waiting",
  },
  silent: {
    label: "Turned on, but nothing has arrived for 3 days",
    consequence: "The pixel may have been removed from your theme, or the storefront has had no visitors.",
    tone: "bad",
  },
  not_installed: {
    label: "Off — storefront insight is not being collected",
    consequence: "Without it Revluma cannot tell you which checkout step shoppers abandon at, or why they leave.",
    tone: "idle",
  },
  removed: {
    label: "Removed",
    consequence: "Checkout step and cart-abandonment evidence has stopped being collected.",
    tone: "idle",
  },
  missing_scope: {
    label: "Shopify has not granted pixel access",
    consequence: "Reconnect the store once to approve it; the pixel is the only write Revluma requests.",
    tone: "bad",
  },
  // The distinction that the old card could not make. When the app version never
  // declared the scope, reconnecting re-requests a permission Shopify cannot
  // offer, and the store comes back identical every time. Saying "reconnect"
  // there sent a merchant round a loop that could not terminate.
  missing_scope_version: {
    label: "This store's app version does not permit storefront insight",
    consequence:
      "Revluma's app version for this store does not declare the pixel permission, so reconnecting cannot grant it. An operator has to update the app's scopes and release a new version.",
    tone: "bad",
  },
  failed: {
    label: "Shopify did not accept the pixel",
    consequence: "Nothing was changed in your store. Try again, and if it repeats it is a Revluma defect.",
    tone: "bad",
  },
  unavailable: {
    label: "State could not be read",
    consequence: "This is a Revluma problem, not a store problem. Reload the page; if it persists, contact support.",
    tone: "bad",
  },
};

const TONE_CLASS: Record<string, string> = {
  good: "bg-emerald-600 text-white",
  waiting: "bg-amber-500 text-white",
  bad: "bg-red-600 text-white",
  idle: "bg-slate-100 text-slate-500 dark:bg-neutral-800 dark:text-neutral-300",
};

/**
 * Revluma analytics pixel for one store.
 *
 * The pixel observes consented storefront and checkout steps — product views,
 * cart, every checkout step, checkout alerts and failed payments — so Revluma
 * can show a merchant where shoppers stop. It changes nothing in the store and
 * can be removed at any time.
 *
 * Placement note: this used to render only inside the "Shopify setup" diagnostics
 * modal, which meant the one control that unlocks checkout-step evidence was
 * three disclosures deep and nobody ever installed it. It is a first-class part
 * of the store card now, and the placement is pinned by a test in
 * `Integrations.test.tsx`.
 */
export function StorePixelCard({
  storeId,
  onReconnect,
  className,
}: {
  storeId: string;
  onReconnect?: () => void;
  className?: string;
}) {
  const [pixel, setPixel] = useState<PixelState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const readOnly = isSupportMode();

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await api.get<{ success: boolean; data: PixelState }>("/funnel/pixel", { store_id: storeId }, { signal });
      const data = res.data?.data;
      if (res.data?.success && data && typeof data.state === "string" && Array.isArray(data.missing_scopes)) {
        setPixel(data);
        return;
      }
      // A failed read used to leave the card rendering nothing at all, which
      // reads as "this store has no pixel" — a different claim from "we could
      // not tell". Say which one it is.
      setPixel((current) => current ?? { state: "unavailable", missing_scopes: [], can_connect: false, enabled_at: null, last_event_at: null, last_error: null });
    } catch {
      setPixel((current) => current ?? { state: "unavailable", missing_scopes: [], can_connect: false, enabled_at: null, last_event_at: null, last_error: null });
    }
  }, [storeId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const act = async (path: "connect" | "disconnect") => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.post<{ success: boolean; data: PixelState }>(`/funnel/pixel/${path}`, { store_id: storeId });
      const data = res.data?.data;
      if (res.data?.success && data && typeof data.state === "string") setPixel(data);
      setMessage(path === "connect" ? "Turned on. Your first events appear after the next storefront visit." : "Turned off.");
    } catch (error) {
      const body = error instanceof ApiError ? (error.body as { error?: { code?: string } } | undefined) : undefined;
      const bodyError = body?.error as { code?: string; message?: string; access_reason?: string } | undefined;
      const code = bodyError?.code;
      // The backend now distinguishes an impossible reconnect from a fixable
      // one; surface its message rather than inventing a second, vaguer one.
      setMessage(code === "PIXEL_SCOPE_REQUIRED"
        ? bodyError?.message || "Shopify has not granted pixel access yet. Reconnect the store to approve it."
        : "Shopify did not accept the request. Try again in a few minutes.");
      void load();
    } finally {
      setBusy(false);
    }
  };

  // Render a real state rather than nothing while the first read is in flight.
  if (!pixel) {
    return (
      <section aria-label="Storefront insight" className={cn("rounded-xl border border-slate-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900", className)}>
        <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-neutral-400">
          <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          Checking storefront insight…
        </div>
      </section>
    );
  }

  // A missing scope that the app version can never grant is a different problem
  // from a merchant who declined consent, and it needs a different actor.
  const effectiveState =
    pixel.state === "missing_scope" && pixel.access_reason === "app_version_missing_scope"
      ? "missing_scope_version"
      : pixel.state;
  const copy = STATE_COPY[effectiveState] ?? {
    label: pixel.state.replaceAll("_", " "),
    tone: "idle" as const,
  };
  const installed = ["awaiting_events", "active", "silent"].includes(pixel.state);
  const healthLine = installed && pixel.state !== "silent" ? pixelHealthLine(pixel.health) : null;

  return (
    <section
      aria-label="Storefront insight"
      className={cn("rounded-xl border border-slate-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900", className)}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", TONE_CLASS[copy.tone])}
        >
          <Activity className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h4 className="text-sm font-semibold">Storefront insight</h4>
            <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400 dark:text-neutral-500">
              Analytics pixel · add only
            </span>
          </div>

          <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-neutral-400">
            Lets Revluma see where shoppers stop between a product page and an order — each checkout
            step, cart removals, checkout warnings and failed payments. It runs only for shoppers who
            allow analytics, stores no names, emails or addresses, and changes nothing in your store.
          </p>

          <p className="mt-2.5 text-sm font-medium text-slate-900 dark:text-white" role="status">
            {copy.label}
            {pixel.last_event_at ? (
              <span className="font-normal text-slate-500 dark:text-neutral-400">
                {" "}· last activity {new Date(pixel.last_event_at).toLocaleString()}
              </span>
            ) : null}
          </p>
          {copy.consequence ? (
            <p className="mt-0.5 text-xs leading-relaxed text-slate-500 dark:text-neutral-400">{copy.consequence}</p>
          ) : null}
          {healthLine ? (
            <p
              data-testid="pixel-health"
              className={cn("mt-1 text-xs leading-relaxed", healthLine.warn ? "text-amber-700 dark:text-amber-400" : "text-slate-500 dark:text-neutral-400")}
            >
              {healthLine.text}
            </p>
          ) : null}

          {message ? (
            <p className="mt-2 text-xs text-slate-600 dark:text-neutral-300" role="status">{message}</p>
          ) : null}

          {!readOnly && (
            <div className="mt-3 flex flex-wrap gap-2">
              {!pixel.can_connect ? (
                pixel.access_reason === "app_version_missing_scope" ? (
                  // No button. Offering one would be the exact bug this state
                  // exists to stop: an action that cannot succeed.
                  <p className="text-xs text-slate-500 dark:text-neutral-400">
                    Nothing you can do here will change this — it needs Revluma to update the app.
                  </p>
                ) : onReconnect ? (
                  <button
                    type="button"
                    onClick={onReconnect}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
                  >
                    Reconnect Shopify to approve pixel access
                  </button>
                ) : null
              ) : installed ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act("disconnect")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-60 dark:border-neutral-700 dark:hover:bg-neutral-800"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                  Turn off storefront insight
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void act("connect")}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-white dark:text-slate-900"
                >
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                  Turn on storefront insight
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default StorePixelCard;

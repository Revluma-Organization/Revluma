import { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CheckCircle2, Clock, Radio, Sparkles, X } from "lucide-react";
import type { FirstLeakReceipt } from "./types";
import { formatCurrency } from "@/lib/currency";
import { cn } from "@/lib/utils";

const DISMISS_STORAGE_PREFIX = "rv_dismissed_leak_receipt_";

export function FirstLeakReceiptCard({
  receipt,
}: {
  receipt?: FirstLeakReceipt | null;
}) {
  const [dismissed, setDismissed] = useState<boolean>(() => {
    if (!receipt?.store_id) return false;
    try {
      return localStorage.getItem(`${DISMISS_STORAGE_PREFIX}${receipt.store_id}`) === receipt.generated_at;
    } catch {
      return false;
    }
  });

  if (!receipt || dismissed) return null;

  const isFastPass = receipt.phase !== "complete";
  const fastSecs = receipt.fast_pass_duration_ms !== null
    ? `${Math.max(1, Math.round(receipt.fast_pass_duration_ms / 1000))}s`
    : "<30s";

  const handleDismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(`${DISMISS_STORAGE_PREFIX}${receipt.store_id}`, receipt.generated_at);
    } catch {
      // ignore storage unavailability
    }
  };

  return (
    <section
      aria-label="First Leak Receipt"
      className="rounded-xl border border-dc-outline-variant bg-dc-surface-lowest p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              First Leak Receipt · {fastSecs} fast pass
            </span>
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium",
                isFastPass
                  ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                  : "border-border bg-bg-2 text-dc-on-surface-variant",
              )}
            >
              {isFastPass ? (
                <>
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  Deep backfill running in background ({receipt.backfill_pending_domains.length} domain{receipt.backfill_pending_domains.length === 1 ? "" : "s"})
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3 w-3 text-emerald-600" aria-hidden="true" />
                  Full history synced
                </>
              )}
            </span>
            <span className="inline-flex items-center gap-1 rounded-full border border-dc-outline-variant bg-dc-surface-low px-2.5 py-0.5 text-[11px] font-medium text-dc-on-surface-variant">
              <Radio className="h-3 w-3" aria-hidden="true" />
              Pixel: {receipt.pixel_status}
            </span>
          </div>

          <h2 className="mt-2 text-sm font-semibold text-dc-on-surface sm:text-base">
            {receipt.shop_name || receipt.shop_domain} — 60-Day Verified Diagnostic
          </h2>
          <p className="mt-0.5 text-xs text-dc-on-surface-variant">
            {receipt.window_60d.orders_count} orders scanned
            {receipt.window_60d.net_sales !== null && receipt.currency
              ? ` · ${formatCurrency(receipt.window_60d.net_sales, receipt.currency)} net sales`
              : ""}
            {receipt.window_60d.unit_cost_skus_synced > 0
              ? ` · ${receipt.window_60d.unit_cost_skus_synced} Shopify SKU costs synced`
              : ""}
            {receipt.window_60d.abandoned_carts_count > 0
              ? ` · ${receipt.window_60d.abandoned_carts_count} open abandoned carts`
              : ""}
          </p>
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label="Dismiss first leak receipt"
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-dc-outline-variant text-dc-on-surface-variant hover:bg-dc-surface-low"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {receipt.top_leaks.length > 0 ? (
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          {receipt.top_leaks.map((leak) => (
            <Link
              key={leak.id}
              to={leak.action_url}
              className="flex flex-col justify-between rounded-lg border border-dc-outline-variant bg-dc-surface-low/60 p-3 transition-colors hover:bg-dc-surface-low"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-dc-on-surface-variant">
                    {leak.severity}
                  </span>
                  {leak.impact_amount !== null && (leak.currency || receipt.currency) ? (
                    <span className="font-mono text-xs font-bold text-rose-600 dark:text-rose-400">
                      {formatCurrency(leak.impact_amount, leak.currency || receipt.currency || "USD")}
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 line-clamp-2 text-xs font-semibold text-dc-on-surface">
                  {leak.title}
                </p>
              </div>
              <span className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-brand">
                Inspect &amp; fix
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </span>
            </Link>
          ))}
        </div>
      ) : (
        <p className="mt-3 rounded-lg border border-dashed border-dc-outline-variant px-3 py-2 text-xs text-dc-on-surface-variant">
          No open leaks flagged across the initial 60-day fast pass. Live Watchdog &amp; pixel telemetry are actively monitoring.
        </p>
      )}
    </section>
  );
}

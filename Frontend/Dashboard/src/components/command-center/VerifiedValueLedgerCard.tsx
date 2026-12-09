import { useState } from "react";
import { CheckCircle2, History, Loader2, RotateCcw, ShieldCheck } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import { cn } from "@/lib/utils";
import { dc } from "./tokens";
import type { VerifiedValueLedger } from "./types";

export interface VerifiedValueLedgerCardProps {
  ledger?: VerifiedValueLedger | null;
  onMutated?: () => void;
  className?: string;
}

function relativeStamp(iso: string | null): string {
  if (!iso) return "Recorded";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "Recorded";
  const mins = Math.max(0, Math.floor((Date.now() - ts) / 60_000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  if (mins < 1440) return `${Math.floor(mins / 60)}h ago`;
  return `${Math.floor(mins / 1440)}d ago`;
}

function statusMeta(status: string): { label: string; className: string } {
  if (status === "executed") {
    return {
      label: "Applied live",
      className: "bg-dc-success-container/70 text-dc-on-success-container",
    };
  }
  if (status === "rolled_back") {
    return {
      label: "Rolled back",
      className: "bg-dc-surface-high text-dc-on-surface-variant",
    };
  }
  if (status === "cleared") {
    return {
      label: "Finding cleared",
      className: "bg-dc-success-container/70 text-dc-on-success-container",
    };
  }
  if (status === "recovered") {
    return {
      label: "Token-matched order",
      className: "bg-dc-success-container/70 text-dc-on-success-container",
    };
  }
  return {
    label: status.replaceAll("_", " "),
    className: "bg-dc-surface-high text-dc-on-surface-variant",
  };
}

export function VerifiedValueLedgerCard({
  ledger,
  onMutated,
  className,
}: VerifiedValueLedgerCardProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  if (!ledger) return null;

  const { summary, timeline } = ledger;
  const hasVerifiedActivity =
    summary.total_actions > 0 ||
    summary.cleared_findings_count > 0 ||
    summary.token_matched_recovered_orders_count > 0 ||
    timeline.length > 0;

  // Keep empty accounts quiet and scannable so the priority queue stays primary.
  if (!hasVerifiedActivity) {
    return (
      <section
        id="verified-value-ledger"
        aria-label="Verified Value Ledger"
        className={cn(
          dc.surface,
          "flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px] text-dc-on-surface-variant sm:px-5",
          className,
        )}
      >
        <div className="flex items-center gap-2">
          <History className="h-3.5 w-3.5 shrink-0 text-dc-primary" aria-hidden="true" />
          <span className="font-semibold text-dc-on-surface">Verified Value Ledger</span>
          <span aria-hidden="true">·</span>
          <span>0 executed fixes recorded yet.</span>
        </div>
        <span className="text-[11px] text-dc-on-surface-variant">
          State transitions &amp; token-matched orders only · No estimated attribution
        </span>
      </section>
    );
  }

  const handleRollback = async (actionId: string, confirmationHash: string) => {
    setBusyId(actionId);
    setError(null);
    setNotice(null);
    try {
      const res = await api.post<{ success: boolean; action?: { status?: string } }>(
        `/commerce/actions/${encodeURIComponent(actionId)}/rollback`,
        { confirmation_hash: confirmationHash },
      );
      if (res.data?.action?.status === "rolled_back") {
        setNotice("Action rolled back cleanly in Shopify.");
        onMutated?.();
      } else {
        setNotice(`Rollback status: ${res.data?.action?.status || "updated"}.`);
        onMutated?.();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { error?: string; message?: string } | undefined;
        setError(body?.error || body?.message || err.message);
      } else {
        setError(err instanceof Error ? err.message : "Could not complete rollback.");
      }
    } finally {
      setBusyId(null);
    }
  };

  const recoveredNetFormatted =
    summary.token_matched_recovered_revenue !== null && summary.currency
      ? formatCurrency(summary.token_matched_recovered_revenue, summary.currency) ??
        `${summary.token_matched_recovered_revenue} ${summary.currency}`
      : "—";

  const visibleEntries = expanded ? timeline : timeline.slice(0, 4);

  return (
    <section
      id="verified-value-ledger"
      aria-labelledby="verified-value-ledger-heading"
      className={cn(dc.surface, "min-w-0 overflow-hidden", className)}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dc-surface-high px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-dc-primary/10 text-dc-primary">
            <ShieldCheck className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2
              id="verified-value-ledger-heading"
              className="font-display text-[15px] font-bold leading-5 tracking-[-0.01em] text-dc-on-surface"
            >
              Verified Value Ledger
            </h2>
            <p className="text-[11.5px] text-dc-on-surface-variant">
              Executed 1-click fixes &amp; before/after verified resolution timeline · Strict state &amp; checkout-token attribution only
            </p>
          </div>
        </div>
        {timeline.length > 4 && (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="cursor-pointer rounded-md border border-dc-outline-variant bg-dc-surface-low px-2.5 py-1 text-[11px] font-semibold text-dc-on-surface transition-colors hover:bg-dc-surface-high"
          >
            {expanded ? "Show fewer" : `View all ${timeline.length}`}
          </button>
        )}
      </div>

      {/* Measured reality summary strip (stacks cleanly below lg) */}
      <div className="grid grid-cols-1 divide-y divide-dc-surface-high border-b border-dc-surface-high lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <div className="px-4 py-3 sm:px-5">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
            1-Click Fixes Applied
          </p>
          <p className="mt-1 font-display text-[19px] font-bold tabular-nums text-dc-on-surface">
            {summary.executed_count}
          </p>
          <p className="mt-0.5 text-[11px] text-dc-on-surface-variant">
            {summary.rolled_back_count > 0
              ? `${summary.rolled_back_count} rolled back safely`
              : "Instant rollback stored per fix"}
          </p>
        </div>

        <div className="px-4 py-3 sm:px-5">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
            Cleared Findings
          </p>
          <p className="mt-1 font-display text-[19px] font-bold tabular-nums text-dc-on-surface">
            {summary.cleared_findings_count}
          </p>
          <p className="mt-0.5 text-[11px] text-dc-on-surface-variant">
            {summary.verified_cleared_after_action_count > 0
              ? `${summary.verified_cleared_after_action_count} cleared after fix execution`
              : "Verified absent on fresh re-sync"}
          </p>
        </div>

        <div className="px-4 py-3 sm:px-5">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
            Token-Matched Orders
          </p>
          <p className="mt-1 font-display text-[19px] font-bold tabular-nums text-dc-on-surface">
            {summary.token_matched_recovered_orders_count}
          </p>
          <p className="mt-0.5 text-[11px] text-dc-on-surface-variant">
            Matched by checkout token / sequence
          </p>
        </div>

        <div className="px-4 py-3 sm:px-5">
          <p className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-dc-on-surface-variant">
            Verified Recovered Net
          </p>
          <p className="mt-1 font-display text-[19px] font-bold tabular-nums text-dc-on-surface">
            {recoveredNetFormatted}
          </p>
          <p className="mt-0.5 text-[11px] text-dc-on-surface-variant">
            {summary.post_fix_redirect_telemetry
              ? `${summary.post_fix_redirect_telemetry.after_broken_sessions} post-fix dead hits`
              : "No guessed attribution"}
          </p>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-center gap-2 border-b border-dc-surface-high bg-dc-success-container/40 px-4 py-2 text-[12px] font-medium text-dc-on-success-container sm:px-5"
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="border-b border-dc-surface-high bg-dc-error-container/40 px-4 py-2 text-[12px] text-dc-on-error-container sm:px-5"
        >
          {error}
        </div>
      )}

      {visibleEntries.length > 0 && (
        <ul className="divide-y divide-dc-surface-high">
          {visibleEntries.map((item) => {
            const badge = statusMeta(item.status);
            return (
              <li
                key={item.id}
                className="flex flex-col gap-2.5 px-4 py-3 sm:px-5 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        "inline-flex items-center rounded px-2 py-0.5 text-[10.5px] font-semibold",
                        badge.className,
                      )}
                    >
                      {badge.label}
                    </span>
                    <p className="truncate text-[13px] font-semibold text-dc-on-surface">
                      {item.title}
                    </p>
                    <span className="text-[11px] tabular-nums text-dc-on-surface-variant">
                      {relativeStamp(item.occurred_at)}
                    </span>
                  </div>

                  <p className="text-[11.5px] text-dc-on-surface-variant">
                    <span className="font-medium text-dc-on-surface">
                      {item.before_after.before_label}
                    </span>
                    <span aria-hidden="true"> → </span>
                    <span className="font-medium text-dc-primary">
                      {item.before_after.after_label}
                    </span>
                  </p>

                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {item.measured_reality.map((chip, idx) => (
                      <span
                        key={`${item.id}-chip-${idx}`}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium",
                          chip.tone === "positive"
                            ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            : chip.tone === "attention"
                              ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                              : "border-dc-outline-variant bg-dc-surface-low text-dc-on-surface-variant",
                        )}
                      >
                        <span>{chip.label}:</span>
                        <span className="font-semibold tabular-nums">{chip.value}</span>
                      </span>
                    ))}
                  </div>
                </div>

                {item.rollback_available && item.action_id && item.confirmation_hash && (
                  <div className="shrink-0">
                    <button
                      type="button"
                      disabled={busyId === item.action_id}
                      onClick={() => void handleRollback(item.action_id!, item.confirmation_hash!)}
                      className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-dc-outline-variant bg-dc-surface-low px-2.5 py-1 text-[11.5px] font-semibold text-dc-on-surface transition-colors hover:bg-dc-surface-high disabled:opacity-50"
                    >
                      {busyId === item.action_id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span>Undo / Rollback</span>
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default VerifiedValueLedgerCard;

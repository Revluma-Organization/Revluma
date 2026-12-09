import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Layers,
  Loader2,
  Lock,
  PauseCircle,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import { cn } from "@/lib/utils";

export interface DiscountShieldSignal {
  id: string;
  severity: "critical" | "high" | "medium" | "low";
  code: string | null;
  discount_id?: string | null;
  title: string;
  summary: string;
  discount_given?: number;
  net_profit?: number;
  velocity_ratio?: number | null;
  distinct_channels?: number | null;
}

export interface DiscountShieldCodeRow {
  id?: string | null;
  code: string;
  discount_id?: string | null;
  title: string;
  status: string;
  typename?: string;
  value_label?: string | null;
  value_summary?: { kind?: string; label?: string } | null;
  ends_at: string | null;
  usage_limit: number | null;
  applies_once_per_customer: boolean | null;
  combines_with: {
    orderDiscounts: boolean;
    productDiscounts: boolean;
    shippingDiscounts: boolean;
  } | null;
  orders_30d: number;
  orders_7d: number;
  prior_weekly_avg: number;
  velocity_ratio?: number | null;
  channels: string[];
  distinct_channels?: number;
  distinct_channels_count?: number;
  gross_sales_30d?: number;
  discount_given_30d?: number;
  discount_bleed_30d?: number;
  cogs_total_30d?: number;
  cogs_30d?: number;
  net_profit_30d?: number;
  true_margin_after_discount_30d?: number;
  net_margin_pct: number | null;
  negative_margin_orders?: number;
  negative_margin_orders_30d?: number;
  rejected_checkouts_7d?: number;
  pixel_rejections_7d?: number;
  risk_score?: number;
  extension_risk_score?: number;
  risk_severity?: "critical" | "high" | "medium" | "low";
  severity?: "critical" | "high" | "medium" | "low";
  reasons?: string[];
  leak_signals?: string[];
  recommended_actions?: Array<{
    action_type: "discount_code_harden" | "discount_code_deactivate";
    label: string;
    description?: string;
    rationale?: string;
    payload?: Record<string, unknown>;
    preview_payload?: Record<string, unknown>;
  }>;
}

export interface DiscountShieldData {
  active_code_count: number;
  unexpired_code_count: number;
  flagged_codes?: Array<{ id?: string; title: string; code: string | null; ends_at: string | null }>;
  currency?: string;
  cogs_mode?: string;
  cogs_coverage_pct?: number;
  cogs_config?: {
    default_cogs_pct: number | null;
    sku_costs: Record<string, number>;
    updated_at?: string | null;
  };
  summary?: {
    active_discount_nodes?: number;
    total_active_codes?: number;
    unexpired_codes_count?: number;
    zombie_no_expiry_count?: number;
    stacking_risk_codes_count?: number;
    dangerous_stacking_count?: number;
    orders_30d?: number;
    total_orders_30d?: number;
    discounted_orders_30d?: number;
    discounted_order_share_pct?: number;
    gross_revenue_discounted?: number;
    discount_total?: number;
    gross_discount_given_30d?: number;
    leaking_discount_bleed_30d?: number;
    cogs_total_discounted?: number;
    cogs_30d?: number;
    net_profit_total?: number;
    true_margin_after_leaks_30d?: number;
    net_margin_pct?: number | null;
    negative_margin_orders_count?: number;
    leaking_codes_count?: number;
  };
  signals?: DiscountShieldSignal[];
  leaking_codes?: DiscountShieldCodeRow[];
  codes?: DiscountShieldCodeRow[];
  actionable_summary?: string | null;
  last_scanned_at?: string | null;
  write_scope_granted?: boolean;
  actions_enabled?: boolean;
}

interface ActionReceipt {
  id: string;
  status: string;
  confirmation_hash?: string | null;
  error_code?: string | null;
  preview?: {
    title?: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  } | null;
}

const COGS_MODE_LABEL: Record<string, { label: string; tone: string }> = {
  verified_sku_cogs: {
    label: "Verified SKU COGS",
    tone: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  merchant_default_cogs_pct: {
    label: "Merchant COGS %",
    tone: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  mixed_sku_and_pct_cogs: {
    label: "SKU + Merchant COGS %",
    tone: "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
  partial_sku_cogs: {
    label: "Partial SKU + 45% Benchmark",
    tone: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
  benchmark_45pct_estimate: {
    label: "45% Benchmark COGS Estimate",
    tone: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  },
};

const REASON_LABELS: Record<string, string> = {
  extension_velocity_spike: "Extension Velocity Spike",
  static_cross_channel_leak: "Cross-Channel Static Leak",
  zombie_no_expiry: "No Expiry (Zombie)",
  dangerous_stacking: "Stacking Enabled",
  negative_margin_orders: "Negative Margin",
  unconstrained_static_code: "No Usage Cap",
  checkout_probing_spike: "Checkout Probing",
};

function money(val: number | undefined | null, currency = "USD") {
  if (val == null || !Number.isFinite(val)) return "--";
  return formatCurrency(val, currency) ?? `${currency} ${val.toFixed(2)}`;
}

function readApiError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = err.body as { error?: string; message?: string } | undefined;
    return body?.error || body?.message || err.message;
  }
  return err instanceof Error ? err.message : "Request failed.";
}

export function DiscountMarginShieldCard({
  storeId,
  shield,
  onRefresh,
}: {
  storeId: string | null;
  shield: DiscountShieldData | null | undefined;
  onRefresh: () => Promise<void> | void;
}) {
  const [scanning, setScanning] = useState(false);
  const [showCogsForm, setShowCogsForm] = useState(false);
  const [cogsPctInput, setCogsPctInput] = useState<string>(() =>
    shield?.cogs_config?.default_cogs_pct != null ? String(shield.cogs_config.default_cogs_pct) : "42",
  );
  const [savingCogs, setSavingCogs] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Per-code guardrail action state
  const [activeCodeKey, setActiveCodeKey] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<"preview" | "confirm" | "rollback" | null>(null);
  const [receipt, setReceipt] = useState<ActionReceipt | null>(null);

  if (!storeId || !shield) return null;

  const currency = shield.currency || "USD";
  const summary = shield.summary;
  const rows = (shield.leaking_codes?.length ? shield.leaking_codes : shield.codes) || [];
  const signals = shield.signals || [];
  const cogsBadge = COGS_MODE_LABEL[shield.cogs_mode || "benchmark_45pct_estimate"] || COGS_MODE_LABEL.benchmark_45pct_estimate;

  const handleScanShopify = async () => {
    setScanning(true);
    setFeedback(null);
    try {
      const res = await api.post<{ success: boolean; data?: { live_scanned?: boolean; live_scan_error?: string | null } }>(
        "/dashboard/watchdog/discount-shield/scan",
        {},
      );
      if (res.data?.data?.live_scan_error) {
        setFeedback({ kind: "err", text: `Live Shopify scan returned: ${res.data.data.live_scan_error}` });
      } else {
        setFeedback({
          kind: "ok",
          text: res.data?.data?.live_scanned
            ? "Synced live Shopify discount nodes, stacking flags (combinesWith), expiry dates, and usage limits."
            : "Discount & Margin Shield refreshed from store telemetry.",
        });
      }
      await onRefresh();
    } catch (err) {
      setFeedback({ kind: "err", text: readApiError(err) });
    } finally {
      setScanning(false);
    }
  };

  const handleSaveCogs = async () => {
    setSavingCogs(true);
    setFeedback(null);
    try {
      const pct = cogsPctInput.trim() === "" ? null : Number(cogsPctInput.trim());
      await api.put("/dashboard/watchdog/discount-shield/cogs", {
        default_cogs_pct: pct,
        sku_costs: shield.cogs_config?.sku_costs || {},
      });
      setShowCogsForm(false);
      setFeedback({ kind: "ok", text: "Updated store COGS ledger and recalculated true post-discount net margins." });
      await onRefresh();
    } catch (err) {
      setFeedback({ kind: "err", text: readApiError(err) });
    } finally {
      setSavingCogs(false);
    }
  };

  const handlePreviewCodeAction = async (
    codeRow: DiscountShieldCodeRow,
    mode: "discount_code_harden" | "discount_code_deactivate",
  ) => {
    const discountId = codeRow.discount_id || codeRow.id;
    if (!discountId) return;
    setActiveCodeKey(codeRow.code);
    setActionBusy("preview");
    setFeedback(null);
    setReceipt(null);
    try {
      const payload: Record<string, unknown> = {
        action_type: mode,
        store_id: storeId,
        discount_id: discountId,
        idempotency_key: `shield-${codeRow.code}-${mode}-${Date.now()}`,
      };
      if (mode === "discount_code_harden") {
        payload.combines_with = { orderDiscounts: false, productDiscounts: false, shippingDiscounts: false };
        payload.ends_at = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
        payload.usage_limit = Math.max((codeRow.orders_30d || 0) + 10, 25);
        payload.applies_once_per_customer = true;
      }
      const res = await api.post<{ success: boolean; action?: ActionReceipt }>(
        "/commerce/actions/preview",
        payload,
      );
      if (res.data?.action) {
        setReceipt(res.data.action);
      }
    } catch (err) {
      setFeedback({ kind: "err", text: readApiError(err) });
    } finally {
      setActionBusy(null);
    }
  };

  const handleConfirmCodeAction = async () => {
    if (!receipt?.id || !receipt.confirmation_hash) return;
    setActionBusy("confirm");
    setFeedback(null);
    try {
      const res = await api.post<{ success: boolean; action?: ActionReceipt }>(
        `/commerce/actions/${encodeURIComponent(receipt.id)}/confirm`,
        { confirmation_hash: receipt.confirmation_hash },
      );
      if (res.data?.action) {
        setReceipt(res.data.action);
        if (res.data.action.status === "executed") {
          setFeedback({ kind: "ok", text: "Guardrail applied live in Shopify. Instant rollback available below." });
          await onRefresh();
        }
      }
    } catch (err) {
      setFeedback({ kind: "err", text: readApiError(err) });
    } finally {
      setActionBusy(null);
    }
  };

  const handleRollbackCodeAction = async () => {
    if (!receipt?.id || !receipt.confirmation_hash) return;
    setActionBusy("rollback");
    setFeedback(null);
    try {
      const res = await api.post<{ success: boolean; action?: ActionReceipt }>(
        `/commerce/actions/${encodeURIComponent(receipt.id)}/rollback`,
        { confirmation_hash: receipt.confirmation_hash },
      );
      if (res.data?.action) {
        setReceipt(res.data.action);
        if (res.data.action.status === "rolled_back") {
          setFeedback({ kind: "ok", text: "Rolled back cleanly in Shopify to exact prior discount settings." });
          await onRefresh();
        }
      }
    } catch (err) {
      setFeedback({ kind: "err", text: readApiError(err) });
    } finally {
      setActionBusy(null);
    }
  };

  return (
    <section className="glass-card space-y-4 p-5" aria-label="Discount and Margin Leak Shield">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-t1">Discount & Margin Leak Shield</h2>
            <span className={cn("rounded-full border px-2.5 py-0.5 text-[10.5px] font-bold", cogsBadge.tone)}>
              {cogsBadge.label}
            </span>
          </div>
          <p className="text-xs text-t3">
            Detects extension coupon injection spikes, cross-channel static leaks, unexpired zombie promos, combinesWith stacking, and true post-COGS net margin bleed.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCogsForm((v) => !v)}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-border bg-bg-2 px-3 py-1.5 text-xs font-semibold text-t1 hover:bg-bg-3"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Configure COGS</span>
          </button>
          <button
            type="button"
            onClick={() => void handleScanShopify()}
            disabled={scanning}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-xl border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/20 disabled:opacity-50"
          >
            <RefreshCw className={cn("h-3.5 w-3.5", scanning && "animate-spin")} aria-hidden="true" />
            <span>Scan Live Shopify Discounts</span>
          </button>
        </div>
      </div>

      {/* Inline COGS configuration drawer */}
      {showCogsForm && (
        <div className="flex flex-wrap items-end justify-between gap-3 rounded-xl border border-border bg-bg-2/80 p-3.5">
          <div className="space-y-1">
            <p className="text-xs font-bold text-t1">Store COGS % Override (Replaces 45% Retail Benchmark)</p>
            <p className="text-[11px] text-t3">
              Enter your true landed Cost of Goods Sold % so Revluma computes exact net margin profit or loss on every discounted order.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={0}
              max={100}
              step={0.5}
              value={cogsPctInput}
              onChange={(e) => setCogsPctInput(e.target.value)}
              aria-label="Default COGS percentage"
              className="w-24 rounded-lg border border-border bg-bg-1 px-2.5 py-1.5 font-mono text-xs text-t1 focus:border-accent focus:outline-none"
            />
            <span className="text-xs font-semibold text-t3">%</span>
            <button
              type="button"
              onClick={() => void handleSaveCogs()}
              disabled={savingCogs}
              className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50"
            >
              {savingCogs ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <Save className="h-3 w-3" aria-hidden="true" />}
              <span>Save COGS</span>
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.kind === "err" ? "alert" : "status"}
          className={cn(
            "rounded-xl border px-3.5 py-2.5 text-xs font-medium",
            feedback.kind === "err"
              ? "border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300"
              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
          )}
        >
          {feedback.text}
        </div>
      )}

      {/* KPI Margin Summary Bar */}
      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-border bg-bg-2/70 p-3">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-t4">Discounts Given (30d)</span>
            <p className="mt-1 font-mono text-lg font-extrabold text-t1">
              {money(summary.gross_discount_given_30d ?? summary.discount_total, currency)}
            </p>
            <p className="text-[11px] text-t3">
              {summary.discounted_orders_30d ?? 0} of {summary.total_orders_30d ?? summary.orders_30d ?? 0} orders
              {summary.discounted_order_share_pct != null ? ` (${summary.discounted_order_share_pct}%)` : ""}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-bg-2/70 p-3">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-t4">Post-COGS Net Profit</span>
            <p
              className={cn(
                "mt-1 font-mono text-lg font-extrabold",
                (summary.net_profit_total ?? summary.true_margin_after_leaks_30d ?? 0) < 0
                  ? "text-red-600 dark:text-red-400"
                  : "text-t1",
              )}
            >
              {money(summary.net_profit_total ?? summary.true_margin_after_leaks_30d, currency)}
            </p>
            <p className="text-[11px] text-t3">
              {summary.net_margin_pct != null ? `${summary.net_margin_pct}% net margin` : "COGS deducted"}
            </p>
          </div>
          <div className="rounded-xl border border-border bg-bg-2/70 p-3">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-t4">Stacking & Zombie Risk</span>
            <p className="mt-1 font-mono text-lg font-extrabold text-t1">
              {summary.zombie_no_expiry_count ?? summary.unexpired_codes_count ?? 0} /{" "}
              {summary.total_active_codes ?? summary.active_discount_nodes ?? 0}
            </p>
            <p className="text-[11px] text-t3">
              {summary.dangerous_stacking_count ?? summary.stacking_risk_codes_count ?? 0} code(s) permit stacking
            </p>
          </div>
          <div className="rounded-xl border border-border bg-bg-2/70 p-3">
            <span className="text-[10.5px] font-bold uppercase tracking-wider text-t4">Negative-Margin Orders</span>
            <p
              className={cn(
                "mt-1 font-mono text-lg font-extrabold",
                (summary.negative_margin_orders_count ?? 0) > 0 ? "text-red-600 dark:text-red-400" : "text-emerald-600 dark:text-emerald-400",
              )}
            >
              {summary.negative_margin_orders_count ?? 0}
            </p>
            <p className="text-[11px] text-t3">
              {summary.leaking_codes_count ?? 0} leaking code(s) flagged
            </p>
          </div>
        </div>
      )}

      {/* Top Forensics Signal Alerts */}
      {signals.length > 0 && (
        <div className="space-y-2">
          {signals.slice(0, 3).map((sig, idx) => (
            <div
              key={`${sig.id}-${sig.code || idx}`}
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs",
                sig.severity === "critical" || sig.severity === "high"
                  ? "border-red-500/30 bg-red-500/5"
                  : "border-amber-500/30 bg-amber-500/5",
              )}
            >
              <div className="flex min-w-0 items-start gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
                <div>
                  <p className="font-bold text-t1">{sig.title}</p>
                  <p className="text-[11.5px] text-t2">{sig.summary}</p>
                </div>
              </div>
              {sig.code && (
                <span className="rounded-md border border-border bg-bg-1 px-2 py-0.5 font-mono text-[11px] font-bold text-t1">
                  {sig.code}
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Leaking / Active Discount Codes Table with 1-Click Guardrails */}
      {rows.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-t3">
          No leaking promo codes or discount bleed detected across synced orders and active discount rules.
        </div>
      ) : (
        <div className="space-y-2.5">
          {rows.slice(0, 8).map((row) => {
            const discountId = row.discount_id || row.id || null;
            const reasons = row.leak_signals || row.reasons || [];
            const valueLabel = row.value_label || row.value_summary?.label || null;
            const giveaway = row.discount_bleed_30d ?? row.discount_given_30d ?? 0;
            const netProfit = row.true_margin_after_discount_30d ?? row.net_profit_30d ?? 0;
            const channelsCount = row.distinct_channels ?? row.distinct_channels_count ?? row.channels?.length ?? 0;
            const isSelected = activeCodeKey === row.code && receipt;
            const stackingEnabled = Boolean(
              row.combines_with &&
                (row.combines_with.orderDiscounts ||
                  row.combines_with.productDiscounts ||
                  row.combines_with.shippingDiscounts),
            );
            return (
              <div
                key={`${row.code}-${discountId || "order"}`}
                className="rounded-xl border border-border bg-bg-2/60 p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-md border border-border bg-bg-1 px-2 py-0.5 font-mono text-xs font-extrabold text-t1">
                        <Tag className="h-3 w-3 text-accent" aria-hidden="true" />
                        {row.code}
                      </span>
                      {valueLabel && (
                        <span className="rounded-full border border-border bg-bg-3 px-2 py-0.5 text-[10.5px] font-bold text-t2">
                          {valueLabel}
                        </span>
                      )}
                      {reasons.map((r) => (
                        <span
                          key={r}
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-bold",
                            r === "negative_margin_orders" || r === "dangerous_stacking" || r === "extension_velocity_spike"
                              ? "border border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300"
                              : "border border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
                          )}
                        >
                          {REASON_LABELS[r] || r}
                        </span>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-t2">
                      <span>
                        30d uses: <strong className="font-mono text-t1">{row.orders_30d}</strong>
                        {row.velocity_ratio ? ` (${row.velocity_ratio}x velocity)` : ""}
                      </span>
                      <span>
                        Giveaway: <strong className="font-mono text-t1">{money(giveaway, currency)}</strong>
                      </span>
                      <span className={netProfit < 0 ? "font-semibold text-red-600 dark:text-red-400" : ""}>
                        Post-COGS net: <strong className="font-mono">{money(netProfit, currency)}</strong>
                        {row.net_margin_pct != null ? ` (${row.net_margin_pct}%)` : ""}
                      </span>
                      {channelsCount > 1 && (
                        <span>
                          Channels ({channelsCount}): {row.channels.slice(0, 3).join(", ")}
                        </span>
                      )}
                      <span>
                        {row.ends_at ? `Ends ${new Date(row.ends_at).toLocaleDateString()}` : "No expiry date"}
                      </span>
                      {stackingEnabled && (
                        <span className="inline-flex items-center gap-1 font-semibold text-red-600 dark:text-red-300">
                          <Layers className="h-3 w-3" aria-hidden="true" />
                          Stacking active
                        </span>
                      )}
                    </div>
                  </div>

                  {discountId && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => void handlePreviewCodeAction(row, "discount_code_harden")}
                        className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-bg-1 px-2.5 py-1 text-[11px] font-semibold text-t1 hover:bg-bg-3 disabled:opacity-50"
                      >
                        <Lock className="h-3 w-3 text-accent" aria-hidden="true" />
                        <span>Harden Guardrails</span>
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => void handlePreviewCodeAction(row, "discount_code_deactivate")}
                        className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-500/20 dark:text-red-300 disabled:opacity-50"
                      >
                        <PauseCircle className="h-3 w-3" aria-hidden="true" />
                        <span>Pause Code</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Inline Verified Preview + Confirm + 1-Click Rollback */}
                {isSelected && receipt && (
                  <div className="mt-3 space-y-2 rounded-lg border border-border bg-bg-1 p-3 text-[11.5px]">
                    <div className="flex items-center gap-1.5 font-bold text-t1">
                      <Eye className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                      <span>{receipt.preview?.title || "Verified Guardrail Preview"}</span>
                    </div>
                    {receipt.preview && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div className="rounded-md border border-border bg-bg-2 p-2">
                          <span className="text-[10px] font-bold uppercase text-t4">Before</span>
                          <pre className="mt-0.5 overflow-x-auto font-mono text-[10.5px] text-t2">
                            {JSON.stringify(receipt.preview.before ?? null, null, 2)}
                          </pre>
                        </div>
                        <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-2">
                          <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-300">After</span>
                          <pre className="mt-0.5 overflow-x-auto font-mono text-[10.5px] text-t1">
                            {JSON.stringify(receipt.preview.after ?? null, null, 2)}
                          </pre>
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {receipt.status === "awaiting_confirmation" && receipt.confirmation_hash && (
                        <button
                          type="button"
                          onClick={() => void handleConfirmCodeAction()}
                          disabled={actionBusy !== null}
                          className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1 text-[11.5px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                        >
                          {actionBusy === "confirm" ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>Approve & Apply to Shopify</span>
                        </button>
                      )}
                      {receipt.status === "executed" && receipt.confirmation_hash && (
                        <button
                          type="button"
                          onClick={() => void handleRollbackCodeAction()}
                          disabled={actionBusy !== null}
                          className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-[11.5px] font-semibold text-amber-800 hover:bg-amber-500/25 dark:text-amber-200 disabled:opacity-50"
                        >
                          {actionBusy === "rollback" ? (
                            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <RotateCcw className="h-3 w-3" aria-hidden="true" />
                          )}
                          <span>1-Click Rollback</span>
                        </button>
                      )}
                      {receipt.status === "rolled_back" && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Rolled back cleanly in Shopify
                        </span>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!rows.length && signals.length === 0 && (
        <div className="flex items-center gap-2 text-[11px] text-t3">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-t4" aria-hidden="true" />
          <span>Run "Scan Live Shopify Discounts" after granting discount scopes to audit live stacking & usage limits.</span>
        </div>
      )}
    </section>
  );
}

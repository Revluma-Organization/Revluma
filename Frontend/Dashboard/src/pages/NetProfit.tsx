import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, DollarSign, Loader2, Save, TrendingDown } from "lucide-react";
import { api } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import { PageHeader } from "@/components/layout/PageHeader";
import { cn } from "@/lib/utils";

interface NetProfitSkuRow {
  key: string;
  sku: string | null;
  title: string;
  variant_title: string | null;
  units_sold: number;
  net_revenue: number;
  discounts_given: number;
  cogs_total: number | null;
  unit_cost: number | null;
  unit_cost_source: string;
  contribution_margin: number | null;
  margin_pct: number | null;
  losing_money: boolean;
}

interface NetProfitResponse {
  has_store: boolean;
  store: { id: string; shop_domain: string | null } | null;
  period_days: number;
  currency: string | null;
  mixed_currency?: boolean;
  truth_status: string;
  summary: {
    orders_count: number;
    gross_collected: number;
    refunds_total: number;
    discounts_given: number;
    net_revenue: number;
    cogs_total: number | null;
    cogs_coverage_pct: number;
    verified_unit_cogs_pct: number;
    shopify_unit_cost_units: number;
    uncovered_units: number;
    shipping_cost_total: number | null;
    payment_fees_total: number | null;
    contribution_margin_before_ads: number | null;
    ad_spend_configured: boolean;
    ad_spend_total: number | null;
    true_net_profit: number | null;
    net_margin_pct: number | null;
  } | null;
  sku_leaderboard: NetProfitSkuRow[];
  losing_money_skus: NetProfitSkuRow[];
  costs_config: {
    shipping_per_order: number | null;
    payment_fee_pct: number | null;
    meta_ad_spend: number | null;
    google_ad_spend: number | null;
    other_ad_spend: number | null;
    ad_spend_period_days: number;
  };
  cogs_metadata: {
    default_cogs_pct: number | null;
    manual_sku_count: number;
    shopify_unit_cost_items: number;
    shopify_unit_cost_skus: number;
    shopify_unit_costs_synced_at: string | null;
  };
}

export default function NetProfit() {
  const [periodDays, setPeriodDays] = useState<number>(30);
  const [data, setData] = useState<NetProfitResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [shippingPerOrder, setShippingPerOrder] = useState("");
  const [paymentFeePct, setPaymentFeePct] = useState("");
  const [metaAdSpend, setMetaAdSpend] = useState("");
  const [googleAdSpend, setGoogleAdSpend] = useState("");
  const [otherAdSpend, setOtherAdSpend] = useState("");
  const requestSeqRef = useRef(0);

  const load = useCallback(async (days: number) => {
    const reqId = ++requestSeqRef.current;
    setLoading(true);
    setNotice(null);
    try {
      const res = await api.get<{ success: boolean; data: NetProfitResponse }>("/dashboard/net-profit", {
        period_days: days,
      });
      if (reqId !== requestSeqRef.current) return;
      const payload = res.data?.data;
      if (payload) {
        setData(payload);
        setShippingPerOrder(payload.costs_config.shipping_per_order != null ? String(payload.costs_config.shipping_per_order) : "");
        setPaymentFeePct(payload.costs_config.payment_fee_pct != null ? String(payload.costs_config.payment_fee_pct) : "");
        setMetaAdSpend(payload.costs_config.meta_ad_spend != null ? String(payload.costs_config.meta_ad_spend) : "");
        setGoogleAdSpend(payload.costs_config.google_ad_spend != null ? String(payload.costs_config.google_ad_spend) : "");
        setOtherAdSpend(payload.costs_config.other_ad_spend != null ? String(payload.costs_config.other_ad_spend) : "");
        setError(null);
      }
    } catch (err) {
      if (reqId !== requestSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Could not load net profit telemetry.");
    } finally {
      if (reqId === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load(periodDays);
  }, [load, periodDays]);

  const handleSaveCosts = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const res = await api.put<{ success: boolean; data: NetProfitResponse }>("/dashboard/net-profit/costs", {
        period_days: periodDays,
        ad_spend_period_days: periodDays,
        shipping_per_order: shippingPerOrder.trim() === "" ? null : Number(shippingPerOrder),
        payment_fee_pct: paymentFeePct.trim() === "" ? null : Number(paymentFeePct),
        meta_ad_spend: metaAdSpend.trim() === "" ? null : Number(metaAdSpend),
        google_ad_spend: googleAdSpend.trim() === "" ? null : Number(googleAdSpend),
        other_ad_spend: otherAdSpend.trim() === "" ? null : Number(otherAdSpend),
      });
      if (res.data?.data) setData(res.data.data);
      setNotice("True Net Profit costs and ad spend updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save cost settings.");
    } finally {
      setSaving(false);
    }
  };

  const currency = data?.currency || "USD";
  const summary = data?.summary;

  return (
    <div className="mx-auto max-w-[1320px] space-y-6">
      <PageHeader
        title="True Net Profit Lens"
        subtitle="Contribution margin and SKU profitability backed by Shopify InventoryItem.unitCost, net-of-refund orders, shipping, fees, and ad spend."
        actions={
          <div className="inline-flex rounded-xl border border-border bg-bg-2 p-1">
            {[7, 14, 30, 60].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setPeriodDays(d)}
                className={cn(
                  "cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors",
                  periodDays === d ? "bg-bg-1 text-t1 shadow-xs" : "text-t3 hover:text-t1",
                )}
              >
                {d}d
              </button>
            ))}
          </div>
        }
      />

      {error && (
        <div role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm font-medium text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Headline Metrics */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="glass-card p-5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-t4">Verified Net Revenue</span>
          <p className="mt-2 font-mono text-2xl font-extrabold text-t1">
            {summary ? formatCurrency(summary.net_revenue, currency) : loading ? "..." : "—"}
          </p>
          <p className="mt-1 text-xs text-t3">
            {summary ? `${summary.orders_count} active orders · ${formatCurrency(summary.refunds_total, currency)} refunded` : "Refunded & cancelled orders excluded"}
          </p>
        </div>

        <div className="glass-card p-5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-t4">COGS &amp; Shopify Unit Cost</span>
          <p className="mt-2 font-mono text-2xl font-extrabold text-t1">
            {summary?.cogs_total !== null && summary?.cogs_total !== undefined
              ? formatCurrency(summary.cogs_total, currency)
              : "Awaiting COGS"}
          </p>
          <p className="mt-1 text-xs text-t3">
            {summary ? `${summary.cogs_coverage_pct}% unit coverage · ${data?.cogs_metadata.shopify_unit_cost_skus || 0} Shopify SKUs synced` : "Sync InventoryItem.unitCost or enter default %"}
          </p>
        </div>

        <div className="glass-card p-5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-t4">Shipping, Fees &amp; Ad Spend</span>
          <p className="mt-2 font-mono text-2xl font-extrabold text-t1">
            {summary
              ? formatCurrency(
                  (summary.shipping_cost_total || 0) + (summary.payment_fees_total || 0) + (summary.ad_spend_total || 0),
                  currency,
                )
              : "—"}
          </p>
          <p className="mt-1 text-xs text-t3">
            {summary?.ad_spend_configured ? "Includes Meta, Google & other ad spend" : "Ad spend not configured (enter below)"}
          </p>
        </div>

        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-t4">
              {summary?.ad_spend_configured ? "True Net Profit" : "Contribution Margin"}
            </span>
            <DollarSign className="h-4 w-4 text-emerald-500" aria-hidden="true" />
          </div>
          <p className={cn(
            "mt-2 font-mono text-2xl font-extrabold",
            summary?.true_net_profit != null && summary.true_net_profit < 0 ? "text-rose-600" : "text-t1",
          )}>
            {summary?.true_net_profit !== null && summary?.true_net_profit !== undefined
              ? formatCurrency(summary.true_net_profit, currency)
              : "Awaiting COGS"}
          </p>
          <p className="mt-1 text-xs text-t3">
            {summary?.net_margin_pct !== null && summary?.net_margin_pct !== undefined
              ? `${summary.net_margin_pct}% net margin`
              : "Before unconfigured COGS / ad spend"}
          </p>
        </div>
      </section>

      {/* Shipping / Payment / Ad Spend Cost Configuration */}
      <form onSubmit={(e) => void handleSaveCosts(e)} className="glass-card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-t1">Shipping, Fees &amp; Ad Spend Inputs ({periodDays}d)</h2>
            <p className="text-xs text-t3">
              Shopify native <code className="font-mono">InventoryItem.unitCost</code> syncs automatically. Add per-order fulfillment and channel ad spend for bottom-line net profit.
            </p>
          </div>
          <button
            type="submit"
            disabled={saving || !data?.has_store}
            className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-strong disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
            <span>Save Cost Profile</span>
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-t2">Shipping / Order ({currency})</span>
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="e.g. 6.50"
              value={shippingPerOrder}
              onChange={(e) => setShippingPerOrder(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-t2">Payment Fee (%)</span>
            <input
              type="number"
              step="0.01"
              min="0"
              max="25"
              placeholder="e.g. 2.9"
              value={paymentFeePct}
              onChange={(e) => setPaymentFeePct(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-t2">Meta Ad Spend ({periodDays}d)</span>
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={metaAdSpend}
              onChange={(e) => setMetaAdSpend(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-t2">Google Ad Spend ({periodDays}d)</span>
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={googleAdSpend}
              onChange={(e) => setGoogleAdSpend(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-semibold text-t2">Other Ad Spend ({periodDays}d)</span>
            <input
              type="number"
              step="0.01"
              min="0"
              placeholder="0.00"
              value={otherAdSpend}
              onChange={(e) => setOtherAdSpend(e.target.value)}
              className="w-full rounded-lg border border-border bg-bg-1 px-3 py-2 text-xs text-t1"
            />
          </label>
        </div>
      </form>

      {/* Bestsellers Losing Money Banner */}
      {data && data.losing_money_skus.length > 0 && (
        <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-800 dark:text-rose-200">
          <TrendingDown className="h-4 w-4 shrink-0 text-rose-600 dark:text-rose-300" aria-hidden="true" />
          <span>
            <strong>{data.losing_money_skus.length} SKU(s) are losing money or below 10% margin</strong> after discounts &amp; COGS — inspect unit costs or discount stacking in Watchdog.
          </span>
        </section>
      )}

      {/* SKU Contribution Margin Leaderboard */}
      <section className="glass-card p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-t1">Per-SKU Contribution Margin Truth</h2>
            <p className="text-xs text-t3">Top SKUs sorted by net revenue, exposing margin compression after discounts, refunds &amp; unit costs.</p>
          </div>
        </div>

        <div className="mt-4 overflow-x-auto">
          {!data || data.sku_leaderboard.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-t3">
              No line-item sales recorded in this {periodDays}-day window yet.
            </p>
          ) : (
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase tracking-wider text-t4">
                  <th className="py-2 pr-3">Product / SKU</th>
                  <th className="px-3 py-2 text-right">Units</th>
                  <th className="px-3 py-2 text-right">Net Revenue</th>
                  <th className="px-3 py-2 text-right">Discounts</th>
                  <th className="px-3 py-2 text-right">Unit Cost</th>
                  <th className="px-3 py-2 text-right">Contribution</th>
                  <th className="py-2 pl-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {data.sku_leaderboard.map((row) => (
                  <tr key={row.key} className="hover:bg-bg-2/40">
                    <td className="py-2.5 pr-3">
                      <p className="font-semibold text-t1">{row.title}</p>
                      <p className="font-mono text-[11px] text-t3">
                        {row.sku || "No SKU"}{row.variant_title ? ` · ${row.variant_title}` : ""}
                      </p>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono">{row.units_sold}</td>
                    <td className="px-3 py-2.5 text-right font-mono font-semibold">{formatCurrency(row.net_revenue, currency)}</td>
                    <td className="px-3 py-2.5 text-right font-mono text-t3">{formatCurrency(row.discounts_given, currency)}</td>
                    <td className="px-3 py-2.5 text-right font-mono">
                      {row.unit_cost !== null ? formatCurrency(row.unit_cost, currency) : "—"}
                      <span className="block text-[10px] text-t4">{row.unit_cost_source.replace(/_/g, " ")}</span>
                    </td>
                    <td className={cn(
                      "px-3 py-2.5 text-right font-mono font-semibold",
                      row.losing_money ? "text-rose-600" : "text-emerald-700 dark:text-emerald-300",
                    )}>
                      {row.contribution_margin !== null ? formatCurrency(row.contribution_margin, currency) : "—"}
                      {row.margin_pct !== null ? ` (${row.margin_pct}%)` : ""}
                    </td>
                    <td className="py-2.5 pl-3 text-right">
                      {row.losing_money ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[10px] font-bold text-rose-700 dark:text-rose-300">
                          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                          Losing Money
                        </span>
                      ) : row.contribution_margin !== null ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                          Profitable
                        </span>
                      ) : (
                        <span className="text-[11px] text-t4">Unverified COGS</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}

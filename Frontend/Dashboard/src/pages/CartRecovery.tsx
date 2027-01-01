import { useState, useEffect, useCallback, useRef } from "react";
import { api, ApiError } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import { PageHeader } from "@/components/layout/PageHeader";
import {
  CheckCircle2,
  Copy,
  Eye,
  Loader2,
  Mail,
  PackageOpen,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShoppingCart,
  TrendingUp,
} from "lucide-react";
import { DESIGN_TOKENS } from "@/lib/DesignConstants";

interface CartRow {
  id: string;
  store_id?: string | null;
  customer_name: string;
  customer_email?: string | null;
  recovery_url?: string | null;
  cart_value: number;
  currency: string | null;
  status: "abandoned" | "in_sequence" | "recovered" | "lost";
  abandoned_at: string;
}

type DeliveryMode = "revluma_sequence" | "shopify_flow" | "klaviyo_webhook";

interface BatchActionRecord {
  id: string;
  status: string;
  confirmation_hash?: string | null;
  preview?: {
    title?: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  } | null;
}

const STATUS_STYLE: Record<CartRow["status"], { label: string; color: string; bg: string }> = {
  abandoned: { label: "Abandoned",  color: "hsl(var(--amber))", bg: "hsl(var(--amber) / 0.10)" },
  in_sequence: { label: "In sequence", color: "hsl(var(--amber))", bg: "hsl(var(--amber) / 0.10)" },
  recovered: { label: "Recovered",  color: "hsl(var(--accent))", bg: "hsl(var(--accent) / 0.10)" },
  lost:      { label: "Lost",       color: "hsl(var(--red))",   bg: "hsl(var(--red)   / 0.10)" },
};

const STAT_TILES = [
  { label: "Total Abandoned",  key: "total_abandoned",  icon: ShoppingCart },
  { label: "Total Recovered",  key: "total_recovered",  icon: TrendingUp },
  { label: "Recovery Rate",    key: "recovery_rate",    icon: RefreshCw },
];

export default function CartRecovery() {
  const [storeId, setStoreId] = useState<string | null>(null);
  const [stats, setStats] = useState<Record<string, string> | null>(null);
  const [carts, setCarts] = useState<CartRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  // Move 4: 1-Click Automated Checkout Recovery orchestration state
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>("revluma_sequence");
  const [destinationUrl, setDestinationUrl] = useState<string>("");
  const [flowEventName, setFlowEventName] = useState<string>("revluma.checkout_recovery");
  const [discountPct, setDiscountPct] = useState<string>("0");
  const [batchBusy, setBatchBusy] = useState<"preview" | "confirm" | "rollback" | null>(null);
  const [batchAction, setBatchAction] = useState<BatchActionRecord | null>(null);

  /**
   * True for as long as this screen is mounted. The actions below await the
   * network and then set state; without this guard an in-flight call that
   * settles after the merchant leaves the page (or after a test unmounts it)
   * writes into a torn-down tree, which is a React warning in the app and a
   * `window is not defined` crash in jsdom.
   */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      const response = await api.get<{
        success: boolean;
        data: {
          store_id?: string | null;
          stats: { total_abandoned: number; total_recovered: number; recovery_rate: number };
          carts: CartRow[];
        };
      }>("/dashboard/cart-recovery");
      if (!mountedRef.current) return;
      const { store_id: nextStoreId, stats: nextStats, carts: nextCarts } = response.data.data;
      setStoreId(nextStoreId || nextCarts?.[0]?.store_id || null);
      setStats({ total_abandoned: String(nextStats.total_abandoned), total_recovered: String(nextStats.total_recovered), recovery_rate: nextStats.recovery_rate + "%" });
      setCarts(nextCarts);
      setError(null);
      setUpdatedAt(new Date());
    } catch (err) {
      if (!mountedRef.current) return;
      setError(err instanceof Error ? err.message : "Unable to load cart recovery data");
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await load();
    };
    void run();
    // Skip the 15s tick while the tab is hidden: the page is often left open in
    // a background tab, and each tick is a full authenticated request.
    const interval = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void run();
    }, 15000);
    return () => { active = false; window.clearInterval(interval); };
  }, [load]);

  const handleAction = async (cartId: string, action: "queue_recovery" | "mark_recovered") => {
    setBusyId(cartId);
    setNotice(null);
    setError(null);
    try {
      const res = await api.post<{ success: boolean; data?: { queued?: boolean; skipped?: boolean; reason?: string; status?: string } }>(
        `/dashboard/cart-recovery/${encodeURIComponent(cartId)}/action`,
        { action },
      );
      if (!mountedRef.current) return;
      if (action === "mark_recovered") {
        setNotice("Checkout marked as recovered.");
      } else if (res.data?.data?.queued) {
        setNotice("Recovery outreach queued via your store recovery transport.");
      } else {
        setNotice(res.data?.data?.reason || "Cart recovery request recorded.");
      }
      await load();
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiError) {
        const body = err.body as { error?: string; code?: string } | undefined;
        setError(body?.error || err.message);
      } else {
        setError(err instanceof Error ? err.message : "Unable to perform cart action.");
      }
    } finally {
      if (mountedRef.current) setBusyId(null);
    }
  };

  const handleCopyLink = async (cart: CartRow) => {
    if (!cart.recovery_url) return;
    try {
      await navigator.clipboard.writeText(cart.recovery_url);
      if (!mountedRef.current) return;
      setCopiedId(cart.id);
      window.setTimeout(() => {
        if (!mountedRef.current) return;
        setCopiedId((prev) => (prev === cart.id ? null : prev));
      }, 2000);
    } catch {
      if (mountedRef.current) setError("Could not copy link to clipboard.");
    }
  };

  const openAbandonedIds = (carts || [])
    .filter((c) => c.status === "abandoned")
    .map((c) => c.id);

  const handleBatchPreview = async () => {
    if (!storeId || openAbandonedIds.length === 0) return;
    setBatchBusy("preview");
    setError(null);
    setNotice(null);
    try {
      const res = await api.post<{ success: boolean; action?: BatchActionRecord }>(
        "/commerce/actions/preview",
        {
          action_type: "checkout_recovery_trigger",
          store_id: storeId,
          cart_ids: openAbandonedIds.slice(0, 50),
          delivery_mode: deliveryMode,
          discount_pct: Number(discountPct || 0),
          ...(deliveryMode !== "revluma_sequence"
            ? {
                destination_url: destinationUrl.trim(),
                flow_event_name: flowEventName.trim() || "revluma.checkout_recovery",
              }
            : {}),
          idempotency_key: `cart-rec-${storeId.slice(0, 8)}-${Date.now()}`,
        },
      );
      if (res.data?.action) {
        if (!mountedRef.current) return;
        setBatchAction(res.data.action);
        setNotice("1-Click Recovery dry-run preview generated. Review scope and opted-in count before confirming.");
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { error?: string } | undefined;
        setError(body?.error || err.message);
      } else {
        setError(err instanceof Error ? err.message : "Could not preview recovery sequence.");
      }
    } finally {
      setBatchBusy(null);
    }
  };

  const handleBatchConfirm = async () => {
    if (!batchAction?.id || !batchAction.confirmation_hash) return;
    setBatchBusy("confirm");
    setError(null);
    try {
      const res = await api.post<{ success: boolean; action?: BatchActionRecord }>(
        `/commerce/actions/${encodeURIComponent(batchAction.id)}/confirm`,
        { confirmation_hash: batchAction.confirmation_hash },
      );
      if (res.data?.action) {
        if (!mountedRef.current) return;
        setBatchAction(res.data.action);
        setNotice("Checkout recovery outreach triggered and recorded in Verified Value Ledger.");
        await load();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { error?: string } | undefined;
        setError(body?.error || err.message);
      } else {
        setError(err instanceof Error ? err.message : "Could not execute checkout recovery.");
      }
    } finally {
      setBatchBusy(null);
    }
  };

  const handleBatchRollback = async () => {
    if (!batchAction?.id || !batchAction.confirmation_hash) return;
    setBatchBusy("rollback");
    setError(null);
    try {
      const res = await api.post<{ success: boolean; action?: BatchActionRecord }>(
        `/commerce/actions/${encodeURIComponent(batchAction.id)}/rollback`,
        { confirmation_hash: batchAction.confirmation_hash },
      );
      if (res.data?.action) {
        if (!mountedRef.current) return;
        setBatchAction(res.data.action);
        setNotice("Pending recovery sequence cancelled and rolled back cleanly.");
        await load();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { error?: string } | undefined;
        setError(body?.error || err.message);
      } else {
        setError(err instanceof Error ? err.message : "Could not rollback checkout recovery.");
      }
    } finally {
      setBatchBusy(null);
    }
  };

  return (
    <div className="mx-auto max-w-[1480px] space-y-6">
      {/* Page header */}
      <PageHeader 
        title="Cart Recovery"
        subtitle="Recover abandoned carts and win back lost revenue."
      />

      {error && <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-600">Live data unavailable: {error}</div>}
      {notice && <div role="status" className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-sm font-medium text-emerald-700 dark:text-emerald-300">{notice}</div>}
      {updatedAt && <p className="text-xs text-t3">Live data · updated {updatedAt.toLocaleTimeString()} · refreshes every 15 seconds</p>}

      {/* Stat tiles */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {STAT_TILES.map(({ label, key, icon: Icon }) => (
          <div key={key} className="glass-card p-5">
            <div className="mb-2 flex items-center gap-2">
              <span
                className="flex h-7 w-7 items-center justify-center rounded-md border"
                style={{ background: "hsl(var(--accent) / 0.10)", borderColor: "hsl(var(--accent) / 0.22)" }}
              >
                <Icon className="h-3.5 w-3.5" style={{ color: "hsl(var(--accent))" }} />
              </span>
              <span className="text-[0.7rem] font-bold uppercase tracking-[0.11em] text-t4">{label}</span>
            </div>
            {loading ? (
              <div className="h-8 w-24 animate-pulse rounded-md bg-bg-4" />
            ) : (
              <div className="display text-[1.6rem] font-extrabold text-t1">
                {stats?.[key] ?? "--"}
              </div>
            )}
          </div>
        ))}
      </section>

      {/* 1-Click Automated Checkout Recovery Orchestrator */}
      {!loading && storeId && openAbandonedIds.length > 0 && (
        <section className="glass-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="section-title">1-Click Automated Checkout Recovery</h3>
              <p className="mt-0.5 text-xs text-t3">
                Preview opted-in reachability and dispatch {openAbandonedIds.length} unqueued abandoned checkout{openAbandonedIds.length === 1 ? "" : "s"} via Revluma sequence, Shopify Flow, or Klaviyo webhook.
              </p>
            </div>
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-t3">Delivery channel</span>
              <select
                value={deliveryMode}
                onChange={(e) => {
                  setDeliveryMode(e.target.value as DeliveryMode);
                  setBatchAction(null);
                }}
                aria-label="Automated recovery channel"
                className="w-full rounded-lg border border-border bg-bg-2 px-2.5 py-2 text-xs text-t1 focus:outline-none"
              >
                <option value="revluma_sequence">Revluma Sequence (consent-checked)</option>
                <option value="shopify_flow">Shopify Flow HTTPS Webhook</option>
                <option value="klaviyo_webhook">Klaviyo Flow HTTPS Webhook</option>
              </select>
            </label>

            <label className="block space-y-1 text-xs">
              <span className="font-semibold text-t3">Incentive cap (0–20%)</span>
              <input
                type="number"
                min={0}
                max={20}
                value={discountPct}
                onChange={(e) => {
                  setDiscountPct(e.target.value);
                  setBatchAction(null);
                }}
                aria-label="Batch recovery incentive percent"
                className="w-full rounded-lg border border-border bg-bg-2 px-2.5 py-2 text-xs text-t1 focus:outline-none"
              />
            </label>

            {deliveryMode !== "revluma_sequence" && (
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-t3">Webhook HTTPS endpoint</span>
                <input
                  type="url"
                  value={destinationUrl}
                  onChange={(e) => {
                    setDestinationUrl(e.target.value);
                    setBatchAction(null);
                  }}
                  placeholder="https://..."
                  aria-label="Flow or Klaviyo webhook URL"
                  className="w-full rounded-lg border border-border bg-bg-2 px-2.5 py-2 font-mono text-xs text-t1 focus:outline-none"
                />
              </label>
            )}
          </div>

          {deliveryMode !== "revluma_sequence" && (
            <div className="mt-2 max-w-xs">
              <label className="block space-y-1 text-xs">
                <span className="font-semibold text-t3">Event name</span>
                <input
                  type="text"
                  value={flowEventName}
                  onChange={(e) => setFlowEventName(e.target.value)}
                  placeholder="revluma.checkout_recovery"
                  aria-label="Recovery event name"
                  className="w-full rounded-lg border border-border bg-bg-2 px-2.5 py-1.5 font-mono text-xs text-t1 focus:outline-none"
                />
              </label>
            </div>
          )}

          {batchAction?.preview && (
            <div className="mt-3 rounded-lg border border-border bg-bg-2 p-3 text-xs">
              <p className="font-semibold text-t1">{batchAction.preview.title || "Recovery Dry-Run Diff"}</p>
              <p className="mt-1 text-t3">
                Before: <span className="font-mono text-t2">{JSON.stringify(batchAction.preview.before ?? null)}</span>
              </p>
              <p className="mt-0.5 text-emerald-600 dark:text-emerald-300">
                After: <span className="font-mono">{JSON.stringify(batchAction.preview.after ?? null)}</span>
              </p>
            </div>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleBatchPreview()}
              disabled={batchBusy !== null}
              className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-bg-2 px-3 py-1.5 text-xs font-semibold text-t1 hover:bg-bg-3 disabled:opacity-50"
            >
              {batchBusy === "preview" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Preview 1-Click Recovery</span>
            </button>

            {batchAction?.status === "awaiting_confirmation" && batchAction.confirmation_hash && (
              <button
                type="button"
                onClick={() => void handleBatchConfirm()}
                disabled={batchBusy !== null}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-[#2B13CF] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#230FB0] disabled:opacity-50"
              >
                {batchBusy === "confirm" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Approve & Launch Recovery</span>
              </button>
            )}

            {batchAction?.status === "executed" && batchAction.confirmation_hash && (
              <button
                type="button"
                onClick={() => void handleBatchRollback()}
                disabled={batchBusy !== null}
                className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
              >
                {batchBusy === "rollback" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Undo / Rollback</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* Carts table */}
      <section className="glass-card p-5">
        <header className="mb-4">
          <h3 className="section-title">Abandoned Carts</h3>
        </header>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead>
              <tr className="text-[0.62rem] font-bold uppercase tracking-[0.11em] text-t4">
                <th className="pb-3 pl-1">Customer</th>
                <th className="pb-3 text-right">Cart Value</th>
                <th className="pb-3 text-center">Status</th>
                <th className="pb-3 text-right">Abandoned At</th>
                <th className="pb-3 pr-1 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading && (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i}>
                    <td className="py-3 pl-1">
                      <div className="h-3 w-36 animate-pulse rounded bg-bg-4" />
                    </td>
                    <td className="py-3 text-right">
                      <div className="ml-auto h-3 w-16 animate-pulse rounded bg-bg-4" />
                    </td>
                    <td className="py-3 text-center">
                      <div className="mx-auto h-5 w-20 animate-pulse rounded-full bg-bg-4" />
                    </td>
                    <td className="py-3 text-right">
                      <div className="ml-auto h-3 w-24 animate-pulse rounded bg-bg-4" />
                    </td>
                    <td className="py-3 pr-1 text-right">
                      <div className="ml-auto h-6 w-16 animate-pulse rounded-md bg-bg-4" />
                    </td>
                  </tr>
                ))
              )}
              {!loading && (!carts || carts.length === 0) && (
                <tr>
                  <td colSpan={5} className="py-20 text-center">
                    <div className={DESIGN_TOKENS.emptyState.container}>
                      <div className={DESIGN_TOKENS.emptyState.iconWrapper}>
                        <PackageOpen className={DESIGN_TOKENS.emptyState.icon} />
                      </div>
                      <h4 className={DESIGN_TOKENS.emptyState.title}>No abandoned carts yet</h4>
                      <p className={DESIGN_TOKENS.emptyState.description}>
                        No abandoned checkouts have been recorded for your connected stores yet.
                      </p>

                    </div>
                  </td>
                </tr>
              )}
              {!loading && carts && carts.length > 0 && carts.map((c) => {
                const s = STATUS_STYLE[c.status];
                return (
                  <tr key={c.id} className="text-[0.78rem] text-t1">
                    <td className="py-3 pl-1 font-medium">{c.customer_name}</td>
                    <td className="py-3 text-right tabular-nums font-semibold">{formatCurrency(c.cart_value, c.currency) ?? c.cart_value.toLocaleString("en-US", { maximumFractionDigits: 2 })}</td>
                    <td className="py-3 text-center">
                      <span
                        className="inline-block rounded-full px-2 py-0.5 text-[0.65rem] font-bold uppercase tracking-wide"
                        style={{ background: s.bg, color: s.color }}
                      >
                        {s.label}
                      </span>
                    </td>
                    <td className="py-3 text-right text-t3">{new Date(c.abandoned_at).toLocaleString()}</td>
                    <td className="py-3 pr-1 text-right">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {c.recovery_url && (
                          <button
                            type="button"
                            onClick={() => void handleCopyLink(c)}
                            className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-bg-2 px-2.5 py-1 text-[11px] font-semibold text-t1 transition-colors hover:bg-bg-3"
                            title="Copy Shopify checkout recovery link"
                          >
                            {copiedId === c.id ? (
                              <CheckCircle2 className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                            ) : (
                              <Copy className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>{copiedId === c.id ? "Copied" : "Copy link"}</span>
                          </button>
                        )}
                        {c.status !== "recovered" && (
                          <button
                            type="button"
                            onClick={() => void handleAction(c.id, "queue_recovery")}
                            disabled={busyId === c.id}
                            className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg bg-[#2B13CF] px-2.5 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#230FB0] disabled:opacity-50"
                          >
                            {busyId === c.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                            ) : (
                              <Mail className="h-3 w-3" aria-hidden="true" />
                            )}
                            <span>{c.status === "in_sequence" ? "Queued" : "Send recovery"}</span>
                          </button>
                        )}
                        {c.status !== "recovered" && (
                          <button
                            type="button"
                            onClick={() => void handleAction(c.id, "mark_recovered")}
                            disabled={busyId === c.id}
                            className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-bg-2 px-2.5 py-1 text-[11px] font-semibold text-t2 transition-colors hover:bg-bg-3 disabled:opacity-50"
                          >
                            <span>Mark recovered</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

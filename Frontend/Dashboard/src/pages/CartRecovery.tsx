import { useState, useEffect, useCallback } from "react";
import { api, ApiError } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import { PageHeader } from "@/components/layout/PageHeader";
import { CheckCircle2, Copy, Loader2, Mail, PackageOpen, RefreshCw, ShoppingCart, TrendingUp } from "lucide-react";
import { DESIGN_TOKENS } from "@/lib/DesignConstants";

interface CartRow {
  id: string;
  customer_name: string;
  customer_email?: string | null;
  recovery_url?: string | null;
  cart_value: number;
  currency: string | null;
  status: "abandoned" | "in_sequence" | "recovered" | "lost";
  abandoned_at: string;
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
  const [stats, setStats] = useState<Record<string, string> | null>(null);
  const [carts, setCarts] = useState<CartRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await api.get<{ success: boolean; data: { stats: { total_abandoned: number; total_recovered: number; recovery_rate: number }; carts: CartRow[] } }>("/dashboard/cart-recovery");
      const { stats: nextStats, carts: nextCarts } = response.data.data;
      setStats({ total_abandoned: String(nextStats.total_abandoned), total_recovered: String(nextStats.total_recovered), recovery_rate: nextStats.recovery_rate + "%" });
      setCarts(nextCarts);
      setError(null);
      setUpdatedAt(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load cart recovery data");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!active) return;
      await load();
    };
    void run();
    const interval = window.setInterval(() => { void run(); }, 15000);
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
      if (action === "mark_recovered") {
        setNotice("Checkout marked as recovered.");
      } else if (res.data?.data?.queued) {
        setNotice("Recovery outreach queued via your store recovery transport.");
      } else {
        setNotice(res.data?.data?.reason || "Cart recovery request recorded.");
      }
      await load();
    } catch (err) {
      if (err instanceof ApiError) {
        const body = err.body as { error?: string; code?: string } | undefined;
        setError(body?.error || err.message);
      } else {
        setError(err instanceof Error ? err.message : "Unable to perform cart action.");
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyLink = async (cart: CartRow) => {
    if (!cart.recovery_url) return;
    try {
      await navigator.clipboard.writeText(cart.recovery_url);
      setCopiedId(cart.id);
      window.setTimeout(() => setCopiedId((prev) => (prev === cart.id ? null : prev)), 2000);
    } catch {
      setError("Could not copy link to clipboard.");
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
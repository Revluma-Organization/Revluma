import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/layout/PageHeader";
import { api, ApiError } from "@/lib/api";
import { Users, Inbox, Mail, Loader2, RefreshCw } from "lucide-react";
import { DESIGN_TOKENS } from "@/lib/DesignConstants";

interface CustomerRow {
  id: string;
  full_name: string;
  email: string;
  orders_count: number;
  ltv: string;
  rfm_segment: string | null;
  consent_email: boolean;
}

interface CustomersPayload {
  store_id: string | null;
  currency: string | null;
  stats: { total_customers: number; active_subscribers: number };
  customers: CustomerRow[];
}

const SEGMENT_STYLE: Record<string, { label: string; color: string; bg: string }> = {
  champion:    { label: "Champion",    color: "hsl(var(--accent))",  bg: "hsl(var(--accent)  / 0.10)" },
  loyal:       { label: "Loyal",       color: "hsl(var(--blue))",   bg: "hsl(var(--blue)   / 0.10)" },
  at_risk:     { label: "At Risk",     color: "hsl(var(--amber))",  bg: "hsl(var(--amber)  / 0.10)" },
  hibernating: { label: "Hibernating", color: "hsl(var(--purple))", bg: "hsl(var(--purple) / 0.10)" },
  lost:        { label: "Lost",        color: "hsl(var(--red))",    bg: "hsl(var(--red)    / 0.10)" },
};

const STAT_TILES = [
  { label: "Total Customers",    key: "total_customers",    icon: Users },
  { label: "Active Subscribers", key: "active_subscribers", icon: Mail },
] as const;

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { error?: string } | null;
    return body?.error || "Customers could not be loaded.";
  }
  return error instanceof Error ? error.message : "Customers could not be loaded.";
}

export default function Customers() {
  const [payload, setPayload] = useState<CustomersPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await api.get<{ success: boolean; data: CustomersPayload }>("/dashboard/customers");
      if (response.data?.success !== true || !response.data?.data) throw new Error("Customers could not be loaded.");
      setPayload(response.data.data);
    } catch (cause) {
      setError(errorMessage(cause));
      setPayload(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const stats = payload?.stats;
  const customers = payload?.customers ?? [];
  const noStore = !loading && !error && payload?.store_id === null;

  return (
    <div className="mx-auto max-w-[1480px] space-y-6">
      <PageHeader
        title="Customers"
        subtitle="View and manage your synced customer base."
        actions={
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border bg-bg-2 px-3 text-[0.78rem] font-medium text-t1 transition-colors hover:border-border-md disabled:opacity-60"
          >
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Refresh
          </button>
        }
      />

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                {(stats?.[key] ?? 0).toLocaleString()}
              </div>
            )}
          </div>
        ))}
      </section>

      <section className="glass-card p-5">
        <header className="mb-4">
          <h3 className="section-title">Customers</h3>
        </header>

        {error && (
          <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-red-500/30 bg-red-500/[0.06] px-4 py-3 text-[0.8rem] text-t1">
            {error}
            <button
              type="button"
              onClick={() => void load()}
              className="font-semibold underline underline-offset-2 hover:text-[hsl(var(--accent))]"
            >
              Retry
            </button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead>
              <tr className="text-[0.62rem] font-bold uppercase tracking-[0.11em] text-t4">
                <th className="pb-3 pl-1">Name</th>
                <th className="pb-3">Email</th>
                <th className="pb-3 text-right">Orders</th>
                <th className="pb-3 text-right">LTV</th>
                <th className="pb-3 pr-1 text-right">Segment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading && (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i}>
                    <td className="py-3 pl-1">
                      <div className="flex items-center gap-2.5">
                        <div className="h-7 w-7 animate-pulse rounded-full bg-bg-4" />
                        <div className="h-3 w-28 animate-pulse rounded bg-bg-4" />
                      </div>
                    </td>
                    <td className="py-3">
                      <div className="h-3 w-40 animate-pulse rounded bg-bg-4" />
                    </td>
                    <td className="py-3 text-right">
                      <div className="ml-auto h-3 w-8 animate-pulse rounded bg-bg-4" />
                    </td>
                    <td className="py-3 text-right">
                      <div className="ml-auto h-3 w-14 animate-pulse rounded bg-bg-4" />
                    </td>
                    <td className="py-3 pr-1 text-right">
                      <div className="ml-auto h-5 w-20 animate-pulse rounded-full bg-bg-4" />
                    </td>
                  </tr>
                ))
              )}
              {!loading && !error && customers.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-20 text-center">
                    <div className={DESIGN_TOKENS.emptyState.container}>
                      <div className={DESIGN_TOKENS.emptyState.iconWrapper}>
                        <Inbox className={DESIGN_TOKENS.emptyState.icon} />
                      </div>
                      <h4 className={DESIGN_TOKENS.emptyState.title}>
                        {noStore ? "No store connected yet" : "No customers synced yet"}
                      </h4>
                      <p className={DESIGN_TOKENS.emptyState.description}>
                        {noStore
                          ? "Connect your Shopify store and Revluma will import your customers."
                          : "Once your store sync brings customer data across, Revluma will segment it here."}
                      </p>
                      <Link
                        to="/dashboard/integrations"
                        className="mt-4 inline-flex items-center rounded-lg bg-[#007FFF] px-5 py-2.5 font-semibold text-white transition-colors hover:bg-[#007FFF]/90"
                      >
                        {noStore ? "Connect your store" : "Check your connection"}
                      </Link>
                    </div>
                  </td>
                </tr>
              )}
              {!loading && !error && customers.map((c) => {
                const seg = c.rfm_segment ? SEGMENT_STYLE[c.rfm_segment] : null;
                const initials = c.full_name
                  .split(" ")
                  .filter(Boolean)
                  .map((part) => part[0])
                  .join("")
                  .slice(0, 2)
                  .toUpperCase();
                return (
                  <tr key={c.id} className="text-[0.78rem] text-t1">
                    <td className="py-3 pl-1">
                      <div className="flex items-center gap-2.5">
                        <span
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[0.65rem] font-bold"
                          style={{ background: "hsl(var(--accent) / 0.12)", border: "1.5px solid hsl(var(--accent) / 0.25)", color: "hsl(var(--accent))" }}
                        >
                          {initials}
                        </span>
                        <span className="font-medium">{c.full_name}</span>
                      </div>
                    </td>
                    <td className="py-3 text-t2">{c.email}</td>
                    <td className="py-3 text-right tabular-nums text-t2">{c.orders_count}</td>
                    <td className="py-3 text-right tabular-nums font-semibold">{c.ltv}</td>
                    <td className="py-3 pr-1 text-right">
                      {seg ? (
                        <span
                          className="inline-block rounded-full px-2 py-0.5 text-[0.65rem] font-bold uppercase tracking-wide"
                          style={{ background: seg.bg, color: seg.color }}
                        >
                          {seg.label}
                        </span>
                      ) : (
                        <span className="text-t4">--</span>
                      )}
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

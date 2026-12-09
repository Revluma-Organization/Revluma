import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  Loader2,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  Tag,
} from "lucide-react";
import { api } from "@/lib/api";
import { formatCurrency } from "@/lib/currency";
import { PageHeader } from "@/components/layout/PageHeader";
import { WatchdogChannelsCard, type WatchdogChannelSummary } from "@/components/watchdog/WatchdogChannelsCard";
import { DiscountMarginShieldCard, type DiscountShieldData } from "@/components/watchdog/DiscountMarginShieldCard";
import { ShopifyFlowConnectorCard, type FlowStatusData } from "@/components/watchdog/ShopifyFlowConnectorCard";
import { cn } from "@/lib/utils";

interface WatchdogIncident {
  id: string;
  dedupe_key?: string;
  type: string;
  category?: string;
  severity: "critical" | "high" | "medium" | "low";
  status: "open" | "acknowledged" | "resolved";
  title: string;
  summary: string;
  detected_at: string;
  updated_at?: string;
  resolved_at?: string | null;
  action_url?: string;
  delivery_receipts?: Record<string, { status?: string }>;
  evidence?: Record<string, unknown>;
  recommended_actions?: Array<{ kind: string; label: string; url?: string }>;
}

interface ThemePublishGuard {
  theme_id: string | null;
  theme_name: string | null;
  previous_theme_id?: string | null;
  previous_theme_name?: string | null;
  published_at: string;
  watch_until: string;
}

interface SyntheticProbeSummary {
  status: string;
  origin?: string | null;
  add_status?: number | null;
  cart_verified?: boolean;
  pdp_atc_broken?: boolean;
  reason?: string | null;
  checked_at: string;
}

interface WatchdogSummary {
  checked_at: string;
  store: {
    id: string;
    domain: string | null;
    name: string;
    status: string;
    sync_status: string;
  } | null;
  status: "healthy" | "needs_attention" | "disconnected";
  pixel: {
    connected: boolean;
    total_events: number;
    error_events: number;
    events_24h: number;
    errors_24h: number;
    last_event_at: string | null;
  };
  themes: {
    active_theme_name: string | null;
    published_at: string | null;
  };
  discounts: {
    total_count: number;
    unexpired_count: number;
  };
  discount_shield?: DiscountShieldData;
  findings: {
    open_count: number;
    critical_open_count: number;
    recent: Array<{
      id: string;
      type: string;
      title: string;
      severity: string;
      detected_at: string;
    }>;
  };
  cart_recovery: {
    abandoned_count: number;
    queued_count: number;
    sent_count: number;
    recovered_count: number;
    recovered_revenue: number;
  };
  actions: {
    executed_count: number;
    rolled_back_count: number;
    recent: Array<{
      id: string;
      action_type: string;
      status: string;
      target_id: string | null;
      confirmation_hash?: string | null;
      executed_at: string | null;
      rolled_back_at: string | null;
      created_at: string;
    }>;
  };
  live_watchdog?: {
    active_incidents: WatchdogIncident[];
    resolved_incidents: WatchdogIncident[];
    theme_publish_guard: ThemePublishGuard | null;
    last_synthetic_probe: SyntheticProbeSummary | null;
    last_evaluated_at: string | null;
    channels: WatchdogChannelSummary | null;
  };
  shopify_flow?: FlowStatusData | null;
}

const INCIDENT_TYPE_LABEL: Record<string, string> = {
  theme_publish_regression: "Post-Theme-Publish Guard",
  paid_ad_burn_oos_404: "Paid Ad-Burn Guard",
  payment_gateway_spike: "Payment Gateway Guard",
  shipping_step_spike: "Shipping & Checkout Guard",
  extension_coupon_bleed: "Coupon & Margin Shield",
};

export default function Watchdog() {
  const [data, setData] = useState<WatchdogSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [runningScan, setRunningScan] = useState(false);
  const [runningProbe, setRunningProbe] = useState(false);
  const [updatingIncidentId, setUpdatingIncidentId] = useState<string | null>(null);
  const [showChannels, setShowChannels] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ success: boolean; data: WatchdogSummary }>("/dashboard/watchdog");
      if (res.data?.data) {
        setData(res.data.data);
        setError(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load watchdog status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 20000);
    return () => window.clearInterval(timer);
  }, [load]);

  const handleRollback = async (act: WatchdogSummary["actions"]["recent"][number]) => {
    setRollingBackId(act.id);
    setNotice(null);
    try {
      const body = act.confirmation_hash ? { confirmation_hash: act.confirmation_hash } : {};
      await api.post(`/commerce/actions/${encodeURIComponent(act.id)}/rollback`, body);
      setNotice("Action rolled back cleanly in Shopify.");
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not roll back action.");
    } finally {
      setRollingBackId(null);
    }
  };

  const handleRunScanNow = async () => {
    setRunningScan(true);
    setError(null);
    setNotice(null);
    try {
      await api.post("/dashboard/watchdog/evaluate", {});
      setNotice("Live Watchdog evaluation completed across pixel, inventory, and checkout funnels.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run Watchdog evaluation.");
    } finally {
      setRunningScan(false);
    }
  };

  const handleRunSyntheticProbe = async () => {
    setRunningProbe(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.post<{
        success: boolean;
        data: { probe: SyntheticProbeSummary };
      }>("/dashboard/watchdog/probe-atc", {});
      const status = res.data?.data?.probe?.status;
      setNotice(
        status === "ok"
          ? "Live Add-to-Cart + Checkout handoff probe passed cleanly."
          : `Live synthetic checkout probe finished with status: ${status || "checked"}.`,
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run live storefront checkout probe.");
    } finally {
      setRunningProbe(false);
    }
  };

  const handleIncidentStatus = async (incidentId: string, status: "acknowledged" | "resolved" | "open") => {
    setUpdatingIncidentId(incidentId);
    setError(null);
    try {
      await api.post(`/dashboard/watchdog/incidents/${encodeURIComponent(incidentId)}/status`, { status });
      setNotice(`Incident marked as ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update incident status.");
    } finally {
      setUpdatingIncidentId(null);
    }
  };

  const healthLabel =
    data?.status === "healthy"
      ? "All monitors healthy"
      : data?.status === "needs_attention"
        ? "Needs merchant attention"
        : "Store disconnected";

  const live = data?.live_watchdog;
  const activeIncidents = live?.active_incidents || [];
  const themeGuard = live?.theme_publish_guard || null;
  const themeGuardMinutesLeft = themeGuard?.watch_until
    ? Math.max(0, Math.round((new Date(themeGuard.watch_until).getTime() - Date.now()) / 60000))
    : 0;
  const themeGuardActive = Boolean(themeGuard && themeGuardMinutesLeft > 0);
  const probe = live?.last_synthetic_probe || null;

  const configuredExternalCount = live?.channels
    ? (["slack", "email", "whatsapp", "webhook"] as const).filter((k) => live.channels?.[k]?.enabled).length
    : 0;

  return (
    <div className="mx-auto max-w-[1320px] space-y-6">
      <PageHeader
        title="Watchdog & Fixes"
        subtitle="Real-time post-theme guard, paid ad-burn detector, checkout failure alarms, and reversible Shopify fixes."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowChannels((v) => !v)}
              className={cn(
                "inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold transition-colors",
                showChannels
                  ? "border-accent/40 bg-accent/10 text-accent"
                  : "border-border bg-bg-2 text-t1 hover:bg-bg-3",
              )}
            >
              <BellRing className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Alert Channels{configuredExternalCount > 0 ? ` (${configuredExternalCount})` : ""}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRunSyntheticProbe()}
              disabled={runningProbe || !data?.store}
              className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border border-border bg-bg-2 px-3.5 py-2 text-xs font-semibold text-t1 transition-colors hover:bg-bg-3 disabled:opacity-50"
            >
              {runningProbe ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>Test Add-to-Cart</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRunScanNow()}
              disabled={runningScan || !data?.store}
              className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border border-border bg-bg-2 px-3.5 py-2 text-xs font-semibold text-t1 transition-colors hover:bg-bg-3 disabled:opacity-50"
            >
              <RefreshCw className={cn("h-3.5 w-3.5", (loading || runningScan) && "animate-spin")} aria-hidden="true" />
              <span>Run Watchdog Scan</span>
            </button>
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

      {/* Live status bar */}
      <section className="glass-card flex flex-wrap items-center justify-between gap-4 p-4">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "inline-flex h-9 w-9 items-center justify-center rounded-xl border",
              data?.status === "healthy"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300"
                : data?.status === "needs_attention"
                  ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-300"
                  : "border-border bg-bg-3 text-t3",
            )}
          >
            <Radio className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-bold text-t1">{loading && !data ? "Checking store pulse..." : healthLabel}</p>
            <p className="text-xs text-t3">
              {data?.store?.domain || data?.store?.name || "No active store connected"}
              {data?.themes.active_theme_name ? ` · Active theme: ${data.themes.active_theme_name}` : ""}
              {probe ? ` · Last ATC probe: ${probe.status}` : ""}
              {data?.checked_at ? ` · Updated ${new Date(data.checked_at).toLocaleTimeString()}` : ""}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/dashboard/overview"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-bg-2 px-3 py-1.5 text-xs font-semibold text-t1 hover:bg-bg-3"
          >
            <span>Open Priorities</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </section>

      {/* Active Post-Theme-Publish Guard banner */}
      {themeGuardActive && themeGuard && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" aria-hidden="true" />
            <div>
              <span className="font-bold">30-Minute Post-Theme-Publish Guard Active:</span>{" "}
              Watching <span className="font-semibold">{themeGuard.theme_name || "published theme"}</span> ({themeGuardMinutesLeft}m remaining)
              {themeGuard.previous_theme_name ? ` · Prior stable theme: ${themeGuard.previous_theme_name}` : ""}
            </div>
          </div>
          {probe && (
            <span className={cn(
              "rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase",
              probe.status === "ok"
                ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : "border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300",
            )}>
              ATC Probe: {probe.status}
            </span>
          )}
        </section>
      )}

      {/* Expandable Alert Channels Panel */}
      {showChannels && (
        <WatchdogChannelsCard
          initialChannels={live?.channels ?? null}
          onUpdated={() => {
            void load();
          }}
        />
      )}

      {/* Real-Time Watchdog Incidents Feed (shown whenever live_watchdog has incidents or was evaluated) */}
      {(activeIncidents.length > 0 || (live && (live.resolved_incidents?.length || 0) > 0)) && (
        <section className="glass-card space-y-3 p-5" aria-label="Live Watchdog Incidents">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-t1">Real-Time Watchdog Incidents</h2>
              <p className="text-xs text-t3">
                Fast-pass anomalies across theme publishes, paid landing URLs, payment gateways, and checkout shipping steps.
              </p>
            </div>
            <span className="rounded-full border border-border bg-bg-2 px-2.5 py-1 text-[11px] font-bold text-t2">
              {activeIncidents.filter((i) => i.status === "open").length} open
            </span>
          </div>

          {activeIncidents.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-t3">
              No active Watchdog emergencies right now. Last checks cleared cleanly.
            </p>
          ) : (
            <div className="space-y-3">
              {activeIncidents.map((inc) => (
                <div
                  key={inc.id}
                  className={cn(
                    "rounded-xl border p-4",
                    inc.severity === "critical"
                      ? "border-red-500/35 bg-red-500/5"
                      : "border-amber-500/35 bg-amber-500/5",
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider",
                            inc.severity === "critical"
                              ? "bg-red-600 text-white"
                              : "bg-amber-500 text-slate-950",
                          )}
                        >
                          {inc.severity}
                        </span>
                        <span className="rounded-full border border-border bg-bg-2 px-2 py-0.5 text-[10px] font-semibold text-t2">
                          {INCIDENT_TYPE_LABEL[inc.type] || inc.type}
                        </span>
                        <span className="text-[11px] text-t3">
                          {new Date(inc.detected_at).toLocaleString()}
                        </span>
                        {inc.status === "acknowledged" && (
                          <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                            Acknowledged
                          </span>
                        )}
                      </div>
                      <h3 className="text-sm font-bold text-t1">{inc.title}</h3>
                      <p className="text-xs leading-relaxed text-t2">{inc.summary}</p>

                      {inc.recommended_actions && inc.recommended_actions.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {inc.recommended_actions.map((act, idx) =>
                            act.url ? (
                              <a
                                key={idx}
                                href={act.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg border border-border bg-bg-1 px-2.5 py-1 text-[11px] font-semibold text-t1 hover:bg-bg-3"
                              >
                                <span>{act.label}</span>
                                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                              </a>
                            ) : null,
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      {inc.status === "open" && (
                        <button
                          type="button"
                          disabled={updatingIncidentId === inc.id}
                          onClick={() => void handleIncidentStatus(inc.id, "acknowledged")}
                          className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-border bg-bg-2 px-2.5 py-1 text-[11px] font-semibold text-t1 hover:bg-bg-3"
                        >
                          Acknowledge
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={updatingIncidentId === inc.id}
                        onClick={() => void handleIncidentStatus(inc.id, "resolved")}
                        className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                      >
                        Resolve
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* 4 Telemetry Tiles */}
      <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-t4">Web Pixel Events (24h)</span>
            <Activity className="h-4 w-4 text-accent" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-t1">
            {data ? data.pixel.events_24h : "--"}
          </p>
          <p className={cn("mt-1 text-xs font-medium", (data?.pixel.errors_24h ?? 0) > 0 ? "text-amber-600 dark:text-amber-400" : "text-t3")}>
            {data
              ? data.pixel.connected
                ? `${data.pixel.errors_24h} checkout/pixel errors in 24h`
                : "Web Pixel not registered yet"
              : "Loading pixel health..."}
          </p>
        </div>

        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-t4">Open Leak Alerts</span>
            <AlertTriangle className="h-4 w-4 text-amber-500" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-t1">
            {data ? data.findings.open_count : "--"}
          </p>
          <p className="mt-1 text-xs text-t3">
            {data ? `${data.findings.critical_open_count} critical / high priority open` : "Checking findings..."}
          </p>
        </div>

        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-t4">Discount Margin Shield</span>
            <Tag className="h-4 w-4 text-accent" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-t1">
            {data ? data.discounts.total_count : "--"}
          </p>
          {data && data.discount_shield && (
            <div className="mt-1">
              <p className="text-xs text-t3">
                {data.discount_shield.actionable_summary || (
                  data.discounts.unexpired_count > 0
                    ? `${data.discounts.unexpired_count} code(s) without an expiry date`
                    : "All active discounts have bounded end dates"
                )}
              </p>
            </div>
          )}
          {!data?.discount_shield && (
            <p className="mt-1 text-xs text-t3">
              {data
                ? data.discounts.unexpired_count > 0
                  ? `${data.discounts.unexpired_count} code(s) without an expiry date`
                  : "All active discounts have bounded end dates"
                : "Checking discount ledger..."}
            </p>
          )}
        </div>

        <div className="glass-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-t4">Recovered Cart Value</span>
            <ShoppingCart className="h-4 w-4 text-emerald-500" aria-hidden="true" />
          </div>
          <p className="mt-2 font-mono text-2xl font-extrabold text-t1">
            {data ? formatCurrency(data.cart_recovery.recovered_revenue, data.discount_shield?.currency || "USD") ?? `$${data.cart_recovery.recovered_revenue}` : "--"}
          </p>
          <p className="mt-1 text-xs text-t3">
            {data
              ? `${data.cart_recovery.abandoned_count} abandoned · ${data.cart_recovery.queued_count} queued · ${data.cart_recovery.recovered_count} won back`
              : "Checking abandoned checkouts..."}
          </p>
        </div>
      </section>

      {/* Discount & Margin Leak Shield Interactive Card */}
      <DiscountMarginShieldCard
        storeId={data?.store?.id ?? null}
        shield={data?.discount_shield}
        onRefresh={load}
      />

      {/* Works with Shopify Flow Trigger & Template Connector */}
      <ShopifyFlowConnectorCard managed flowStatus={data?.shopify_flow ?? null} />

      {/* Split Panel: Verified Fix Ledger + Active Findings */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="glass-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-t1">Verified Fix & Rollback Ledger</h2>
              <p className="text-xs text-t3">
                {data ? `${data.actions.executed_count} executed · ${data.actions.rolled_back_count} rolled back` : "1-click Shopify action receipts"}
              </p>
            </div>
            <ShieldCheck className="h-5 w-5 text-emerald-500" aria-hidden="true" />
          </div>

          <div className="mt-4 space-y-2.5">
            {!data || data.actions.recent.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-t3">
                No Shopify mutations executed yet. Preview any 1-click fix inside a Command Center finding drawer.
              </p>
            ) : (
              data.actions.recent.map((act) => (
                <div
                  key={act.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-bg-2/70 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs font-semibold text-t1">{act.action_type}</p>
                    <p className="text-[11px] text-t3">
                      Status: <span className="font-semibold text-t2">{act.status}</span>
                      {act.target_id ? ` · ${act.target_id}` : ""}
                      {act.executed_at ? ` · ${new Date(act.executed_at).toLocaleDateString()}` : ""}
                    </p>
                  </div>
                  {act.status === "executed" && !act.rolled_back_at && (
                    <button
                      type="button"
                      onClick={() => void handleRollback(act)}
                      disabled={rollingBackId !== null}
                      className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                    >
                      {rollingBackId === act.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      )}
                      <span>Undo</span>
                    </button>
                  )}
                  {act.status === "rolled_back" && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-t3">
                      <CheckCircle2 className="h-3 w-3 text-emerald-500" aria-hidden="true" />
                      Rolled back
                    </span>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        <section className="glass-card p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-t1">Open Signals Watched</h2>
              <p className="text-xs text-t3">Findings monitored across scheduled & fast-pass scans</p>
            </div>
            <Link to="/dashboard/overview" className="text-xs font-semibold text-accent hover:underline">
              Inspect all
            </Link>
          </div>

          <div className="mt-4 space-y-2.5">
            {!data || data.findings.recent.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-xs text-t3">
                Zero open issues detected right now.
              </p>
            ) : (
              data.findings.recent.map((item) => (
                <Link
                  key={item.id}
                  to={`/dashboard/overview?finding=${encodeURIComponent(item.id)}`}
                  className="flex items-center justify-between gap-3 rounded-xl border border-border bg-bg-2/70 px-3.5 py-2.5 transition-colors hover:bg-bg-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-t1">{item.title}</p>
                    <p className="text-[11px] text-t3">
                      {item.severity.toUpperCase()} · {new Date(item.detected_at).toLocaleDateString()}
                    </p>
                  </div>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-t3" aria-hidden="true" />
                </Link>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

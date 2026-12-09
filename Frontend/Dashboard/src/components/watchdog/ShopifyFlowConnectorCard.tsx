import { useCallback, useEffect, useState } from "react";
import { Check, Copy, Loader2, Send, Workflow } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

interface FlowTriggerDef {
  key: string;
  handle: string;
  title: string;
  description: string;
  fields: string[];
}

interface FlowTemplate {
  id: string;
  trigger_key: string;
  name: string;
  plan_requirement: string;
  steps: string[];
}

interface FlowDelivery {
  id: string;
  trigger_key: string;
  handle: string;
  status: string;
  error: string | null;
  sent_at: string;
}

export interface FlowStatusData {
  has_store: boolean;
  store: { id: string; shop_domain: string | null } | null;
  flow_scope_granted: boolean;
  config: {
    enabled: boolean;
    high_value_cart_threshold: number;
    triggers: {
      revenue_leak_detected: boolean;
      checkout_error_spike: boolean;
      high_value_cart_unrecovered: boolean;
    };
    recent_deliveries: FlowDelivery[];
  };
  triggers_catalog: FlowTriggerDef[];
  templates: FlowTemplate[];
}

export function ShopifyFlowConnectorCard({
  flowStatus,
  managed = false,
}: {
  flowStatus?: FlowStatusData | null;
  managed?: boolean;
}) {
  const [data, setData] = useState<FlowStatusData | null>(flowStatus ?? null);
  const [loading, setLoading] = useState(!managed && flowStatus === undefined);
  const [saving, setSaving] = useState(false);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (flowStatus !== undefined) {
      setData(flowStatus);
      setLoading(false);
    }
  }, [flowStatus]);

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ success: boolean; data: FlowStatusData }>("/dashboard/shopify-flow");
      if (res.data?.data) setData(res.data.data);
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (managed || flowStatus !== undefined) return;
    void load();
  }, [load, managed, flowStatus]);

  const handleToggleTrigger = async (key: keyof FlowStatusData["config"]["triggers"]) => {
    if (!data) return;
    setSaving(true);
    setNotice(null);
    try {
      const nextTriggers = {
        ...data.config.triggers,
        [key]: !data.config.triggers[key],
      };
      const res = await api.put<{ success: boolean; data: FlowStatusData }>("/dashboard/shopify-flow", {
        enabled: true,
        high_value_cart_threshold: data.config.high_value_cart_threshold,
        triggers: nextTriggers,
      });
      if (res.data?.data) setData(res.data.data);
      setNotice("Shopify Flow trigger preferences updated.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not update Shopify Flow triggers.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMaster = async () => {
    if (!data) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await api.put<{ success: boolean; data: FlowStatusData }>("/dashboard/shopify-flow", {
        enabled: !data.config.enabled,
        high_value_cart_threshold: data.config.high_value_cart_threshold,
        triggers: data.config.triggers,
      });
      if (res.data?.data) setData(res.data.data);
      setNotice(res.data?.data?.config?.enabled ? "Works with Shopify Flow connector enabled." : "Shopify Flow triggers paused.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not toggle Shopify Flow.");
    } finally {
      setSaving(false);
    }
  };

  const handleTestTrigger = async (triggerKey: string) => {
    setTestingKey(triggerKey);
    setNotice(null);
    try {
      const res = await api.post<{
        success: boolean;
        data: { delivered: boolean; receipt?: FlowDelivery };
      }>("/dashboard/shopify-flow/test", { trigger_key: triggerKey });
      const status = res.data?.data?.receipt?.status || "dispatched";
      setNotice(
        status === "delivered"
          ? `Test Flow trigger (${triggerKey}) accepted by Shopify Flow.`
          : `Test Flow trigger recorded status: ${status}.`,
      );
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not dispatch test Flow trigger.");
    } finally {
      setTestingKey(null);
    }
  };

  const copyTemplate = async (tpl: FlowTemplate) => {
    const text = `${tpl.name}\n${tpl.steps.join("\n")}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(tpl.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // ignore clipboard errors in headless environments
    }
  };

  if (loading && !data) return null;
  if (!data?.has_store) return null;

  return (
    <section className="glass-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-300">
            <Workflow className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-t1">Works with Shopify Flow</h2>
              <span
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase",
                  data.config.enabled
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-border bg-bg-2 text-t3",
                )}
              >
                {data.config.enabled ? "Active" : "Standby"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-t3">
              Route Revluma revenue leaks, checkout spikes, and high-value carts straight to Slack, Shopify tags, hold fulfillment, or Klaviyo.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleToggleMaster()}
          disabled={saving}
          className={cn(
            "inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors",
            data.config.enabled
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
              : "border-border bg-bg-2 text-t1 hover:bg-bg-3",
          )}
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : null}
          <span>{data.config.enabled ? "Flow Enabled" : "Enable Flow Connector"}</span>
        </button>
      </div>

      {notice && (
        <p role="status" className="mt-3 rounded-lg border border-border bg-bg-2 px-3 py-2 text-xs text-t1">
          {notice}
        </p>
      )}

      <div className="mt-4 grid gap-3 lg:grid-cols-3">
        {data.triggers_catalog.map((trg) => {
          const k = trg.key as keyof FlowStatusData["config"]["triggers"];
          const enabled = Boolean(data.config.triggers[k]);
          return (
            <div key={trg.key} className="flex flex-col justify-between rounded-xl border border-border bg-bg-2/60 p-3.5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-t1">{trg.title}</span>
                  <button
                    type="button"
                    onClick={() => void handleToggleTrigger(k)}
                    disabled={saving}
                    className={cn(
                      "rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase cursor-pointer",
                      enabled
                        ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                        : "border-border bg-bg-3 text-t3",
                    )}
                  >
                    {enabled ? "On" : "Off"}
                  </button>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-t3">{trg.description}</p>
                <p className="mt-2 font-mono text-[10px] text-t4">
                  handle: {trg.handle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleTestTrigger(trg.key)}
                disabled={testingKey !== null}
                className="mt-3 inline-flex min-h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border bg-bg-1 px-2.5 py-1 text-[11px] font-semibold text-t1 hover:bg-bg-3"
              >
                {testingKey === trg.key ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="h-3 w-3" aria-hidden="true" />
                )}
                <span>Send Test Trigger</span>
              </button>
            </div>
          );
        })}
      </div>

      {/* Ready-to-import Shopify Flow Workflow Templates */}
      <div className="mt-4 border-t border-border pt-4">
        <p className="text-xs font-semibold text-t2">Shopify Flow Workflow Templates (Grow / Advanced / Plus)</p>
        <div className="mt-2 grid gap-2.5 md:grid-cols-3">
          {data.templates.map((tpl) => (
            <div key={tpl.id} className="rounded-xl border border-border bg-bg-2/40 p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="text-xs font-semibold text-t1">{tpl.name}</p>
                <button
                  type="button"
                  onClick={() => void copyTemplate(tpl)}
                  className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded border border-border bg-bg-1 px-2 text-[10px] font-semibold text-t2 hover:bg-bg-3"
                >
                  {copiedId === tpl.id ? <Check className="h-3 w-3 text-emerald-500" aria-hidden="true" /> : <Copy className="h-3 w-3" aria-hidden="true" />}
                  <span>{copiedId === tpl.id ? "Copied" : "Copy"}</span>
                </button>
              </div>
              <ul className="mt-2 space-y-1 text-[11px] text-t3">
                {tpl.steps.map((step) => (
                  <li key={step}>• {step}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

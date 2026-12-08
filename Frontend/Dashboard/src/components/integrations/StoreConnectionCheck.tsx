import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { api } from "@/lib/api";
import { isSupportMode } from "@/lib/support/supportMode";
import { cn } from "@/lib/utils";

export type ConnectionCheckItem = {
  id: string;
  status: "ok" | "warning" | "error" | "in_progress" | "skipped" | string;
  title: string;
  message: string;
  code?: string;
  action?: "reconnect" | "retry" | "retry_sync" | null | string;
};

export type ConnectionCheckResult = {
  contract_version: "rev-connection-check-v1";
  store_id: string;
  overall: "ok" | "warning" | "error";
  checks: ConnectionCheckItem[];
  checked_at: string;
  duration_ms: number;
};

// The server answers within 15 s by contract; the browser gives up at 25 s so a
// lost network or a cold server is reported as an error, never an endless spinner.
export const CONNECTION_CHECK_TIMEOUT_MS = 25_000;

function valid(data: unknown): data is ConnectionCheckResult {
  const value = data as ConnectionCheckResult | undefined;
  return value?.contract_version === "rev-connection-check-v1" && ["ok", "warning", "error"].includes(value.overall) && Array.isArray(value.checks);
}

const HEADLINE: Record<ConnectionCheckResult["overall"], string> = {
  ok: "Everything is working",
  warning: "Working, with something to review",
  error: "Needs attention",
};

function StatusIcon({ status }: { status: string }) {
  if (status === "ok") return <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />;
  if (status === "error") return <XCircle className="h-4 w-4 text-red-600" aria-hidden="true" />;
  if (status === "in_progress") return <Loader2 className="h-4 w-4 animate-spin text-teal-600 motion-reduce:animate-none" aria-hidden="true" />;
  if (status === "skipped") return <span className="block h-2 w-2 rounded-full bg-slate-300" aria-hidden="true" />;
  return <AlertTriangle className="h-4 w-4 text-amber-600" aria-hidden="true" />;
}

const STATUS_WORD: Record<string, string> = { ok: "OK", warning: "Review", error: "Error", in_progress: "In progress", skipped: "Not checked" };

/**
 * "Check connection" for one store, like any connector: Revluma asks Shopify
 * directly and reports within seconds whether the connection, permissions,
 * data sync and live updates work, with the next step when something doesn't.
 */
export function StoreConnectionCheck({ storeId, onReconnect, onRetrySync, onAuthorizationInvalidated }: { storeId: string; onReconnect?: () => void; onRetrySync?: () => void; onAuthorizationInvalidated?: () => void }) {
  const [result, setResult] = useState<ConnectionCheckResult | null>(null);
  const [checking, setChecking] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const generation = useRef(0);
  const notifiedInvalidation = useRef(false);
  const onAuthorizationInvalidatedRef = useRef(onAuthorizationInvalidated);
  onAuthorizationInvalidatedRef.current = onAuthorizationInvalidated;
  const readOnly = isSupportMode();

  useEffect(() => {
    notifiedInvalidation.current = false;
  }, [storeId]);

  const run = useCallback(async () => {
    const request = ++generation.current;
    setChecking(true);
    setFailure(null);
    try {
      const res = await api.get<{ success: boolean; data: ConnectionCheckResult }>(`/stores/${encodeURIComponent(storeId)}/connection-check`, undefined, { timeoutMs: CONNECTION_CHECK_TIMEOUT_MS });
      if (request !== generation.current) return;
      if (res.data?.success !== true || !valid(res.data.data)) throw new Error("invalid");
      setResult(res.data.data);
      const invalidated = res.data.data.checks.some(
        (check) => check.id === "connection" && check.code === "SHOPIFY_AUTHORIZATION_INVALID",
      );
      if (invalidated) {
        if (!notifiedInvalidation.current) {
          notifiedInvalidation.current = true;
          onAuthorizationInvalidatedRef.current?.();
        }
      } else {
        notifiedInvalidation.current = false;
      }
    } catch (error) {
      if (request !== generation.current) return;
      const status = typeof error === "object" && error !== null && "status" in error ? (error as { status?: unknown }).status : undefined;
      setFailure(status === 404
        ? "This store is no longer connected to your workspace."
        : "Revluma couldn’t complete the check within 25 seconds. Your connection may still be fine; check again in a moment.");
    } finally {
      if (request === generation.current) setChecking(false);
    }
  }, [storeId]);

  useEffect(() => {
    void run();
    return () => { generation.current += 1; };
  }, [run]);

  const overall = failure ? "error" : result?.overall;
  return (
    <section aria-label="Connection check" className="mt-5 rounded-xl border border-slate-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden="true" className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full",
            checking ? "bg-slate-100 text-slate-500 dark:bg-neutral-800" : overall === "ok" ? "bg-emerald-600 text-white" : overall === "error" ? "bg-red-600 text-white" : "bg-amber-500 text-white")}>
            {checking ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <ShieldCheck className="h-4 w-4" />}
          </span>
          <div className="min-w-0">
            <h4 className="text-sm font-semibold">Connection check</h4>
            <p className="mt-0.5 text-xs text-slate-500" role="status" aria-live="polite">
              {checking ? "Checking with Shopify…" : failure ? "Check didn’t complete" : result ? `${HEADLINE[result.overall]} · checked ${new Date(result.checked_at).toLocaleTimeString()} in ${(result.duration_ms / 1000).toFixed(1)} s` : ""}
            </p>
          </div>
        </div>
        <button type="button" onClick={() => void run()} disabled={checking} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-60 dark:border-neutral-700 dark:hover:bg-neutral-800">
          <RefreshCw className={cn("h-3.5 w-3.5", checking && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
          {checking ? "Checking…" : "Check again"}
        </button>
      </div>
      {failure && <p className="mt-3 rounded-lg border border-red-500/25 bg-red-500/5 p-3 text-xs text-red-700 dark:text-red-300" role="alert">{failure}</p>}
      {!failure && result && (
        <ul className="mt-3 space-y-2">
          {result.checks.map(check => (
            <li key={check.id} className="flex items-start gap-2.5 text-xs">
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center"><StatusIcon status={check.status} /></span>
              <div className="min-w-0 flex-1">
                <p className="font-medium text-slate-900 dark:text-white">{check.title} <span className="font-normal text-slate-500">· {STATUS_WORD[check.status] || check.status}</span></p>
                <p className="mt-0.5 break-words leading-relaxed text-slate-500">{check.message}</p>
                {!readOnly && check.status !== "ok" && check.action === "reconnect" && onReconnect && (
                  <button type="button" onClick={onReconnect} className="mt-1.5 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50 dark:border-neutral-700 dark:hover:bg-neutral-800">Reconnect Shopify</button>
                )}
                {!readOnly && check.status !== "ok" && check.action === "retry_sync" && onRetrySync && (
                  <button type="button" onClick={onRetrySync} className="mt-1.5 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-semibold hover:bg-slate-50 dark:border-neutral-700 dark:hover:bg-neutral-800">Retry sync</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

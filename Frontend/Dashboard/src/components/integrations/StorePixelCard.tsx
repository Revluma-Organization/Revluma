import { useCallback, useEffect, useState } from "react";
import { Activity, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { isSupportMode } from "@/lib/support/supportMode";
import { cn } from "@/lib/utils";

export type PixelState = {
  state: "not_installed" | "awaiting_events" | "active" | "silent" | "failed" | "missing_scope" | "removed" | string;
  missing_scopes: string[];
  can_connect: boolean;
  enabled_at: string | null;
  last_event_at: string | null;
  last_error: string | null;
};

const STATE_TEXT: Record<string, string> = {
  not_installed: "Not added yet",
  awaiting_events: "Added. Waiting for the first storefront visit.",
  active: "Receiving storefront and checkout activity",
  silent: "Added, but no activity received for 3 days",
  failed: "Shopify did not accept the pixel",
  missing_scope: "Needs pixel access in Shopify",
  removed: "Removed",
};

/**
 * Revluma analytics pixel for one store. The pixel observes consented
 * storefront and checkout steps (product views, cart, checkout steps,
 * checkout alerts) so Revluma can show where shoppers stop. It changes
 * nothing in the store and can be removed at any time.
 */
export function StorePixelCard({ storeId, onReconnect }: { storeId: string; onReconnect?: () => void }) {
  const [pixel, setPixel] = useState<PixelState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const readOnly = isSupportMode();

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await api.get<{ success: boolean; data: PixelState }>("/funnel/pixel", { store_id: storeId }, { signal });
      const data = res.data?.data;
      if (res.data?.success && data && typeof data.state === "string" && Array.isArray(data.missing_scopes)) setPixel(data);
    } catch {
      /* status stays unknown; the card shows nothing misleading */
    }
  }, [storeId]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const act = async (path: "connect" | "disconnect") => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.post<{ success: boolean; data: PixelState }>(`/funnel/pixel/${path}`, { store_id: storeId });
      const data = res.data?.data;
      if (res.data?.success && data && typeof data.state === "string") setPixel(data);
      setMessage(path === "connect" ? "Pixel added. Activity appears after the next storefront visit." : "Pixel removed.");
    } catch (error) {
      const body = error instanceof ApiError ? (error.body as { error?: { code?: string } } | undefined) : undefined;
      const code = body?.error?.code;
      setMessage(code === "PIXEL_SCOPE_REQUIRED"
        ? "Reconnect Shopify first to grant pixel access."
        : "Shopify did not accept the request. Try again in a few minutes.");
      void load();
    } finally {
      setBusy(false);
    }
  };

  if (!pixel) return null;
  const installed = ["awaiting_events", "active", "silent"].includes(pixel.state);
  const healthy = pixel.state === "active";

  return (
    <section aria-label="Storefront activity pixel" className="mt-5 rounded-xl border border-slate-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className={cn("mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full", healthy ? "bg-emerald-600 text-white" : "bg-slate-100 text-slate-500 dark:bg-neutral-800")}>
          <Activity className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold">Checkout step tracking</h4>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Adds the Revluma analytics pixel so Revluma can see where shoppers stop between product page and order, including checkout warnings and failed payments. It only runs for shoppers who allow analytics, stores no names, emails or addresses, and changes nothing in your store.
          </p>
          <p className="mt-2 text-xs font-medium" role="status">
            {STATE_TEXT[pixel.state] || pixel.state.replaceAll("_", " ")}
            {pixel.last_event_at ? ` · last activity ${new Date(pixel.last_event_at).toLocaleString()}` : ""}
          </p>
          {message && <p className="mt-1 text-xs text-slate-600 dark:text-neutral-300" role="status">{message}</p>}
          {!readOnly && (
            <div className="mt-3 flex flex-wrap gap-2">
              {!pixel.can_connect ? (
                onReconnect ? (
                  <button type="button" onClick={onReconnect} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:border-neutral-700 dark:hover:bg-neutral-800">
                    Reconnect Shopify to allow the pixel
                  </button>
                ) : null
              ) : installed ? (
                <button type="button" disabled={busy} onClick={() => void act("disconnect")} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 disabled:opacity-60 dark:border-neutral-700 dark:hover:bg-neutral-800">
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                  Remove pixel
                </button>
              ) : (
                <button type="button" disabled={busy} onClick={() => void act("connect")} className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-60 dark:bg-white dark:text-slate-900">
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
                  Add the Revluma pixel
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default StorePixelCard;

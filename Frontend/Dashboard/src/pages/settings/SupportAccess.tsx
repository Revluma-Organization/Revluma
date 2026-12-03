import { useCallback, useEffect, useState, type FC } from "react";
import { AlertCircle, Eye, Loader2, LifeBuoy, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { BillingPageHeader, panelClass } from "@/components/billing/BillingPageHeader";
import { api, ApiError } from "@/lib/api";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { useAuthStore } from "@/store/authStore";
import { cn } from "@/lib/utils";

/**
 * Settings > Support access.
 *
 * The merchant decides whether the Revluma team can open a view of this
 * dashboard (to check a fix or a new feature works for them, without asking
 * for screenshots), and sees every time it was used, by whom and why.
 * Switching it off ends any open view immediately.
 */

interface SupportView {
  id: string;
  actor: string;
  reason: string;
  opened_at: string;
  ends_at: string;
  active: boolean;
}

interface SupportAccessData {
  enabled: boolean;
  recent_views: SupportView[];
  revoked?: number;
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: SupportAccessData };

function formatWhen(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.message) return error.message;
  return fallback;
}

const SupportAccess: FC = () => {
  const role = useAuthStore((s) => s.user?.role);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const canChange = !role || role === "unknown" || role === "owner" || role === "admin";

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ success: boolean; data: SupportAccessData }>("/settings/support-access");
      setState({ status: "ready", data: res.data.data });
    } catch (error) {
      setState({ status: "error", message: errorMessage(error, "Support access settings could not be loaded.") });
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const toggle = async (enabled: boolean) => {
    setSaving(true);
    try {
      const res = await api.put<{ success: boolean; data: SupportAccessData }>("/settings/support-access", { enabled });
      setState({ status: "ready", data: res.data.data });
      toast.success(enabled ? "Revluma support access is on." : "Revluma support access is off.", {
        description: !enabled && res.data.data.revoked ? "The open support view was ended." : undefined,
      });
    } catch (error) {
      toast.error(errorMessage(error, "That didn't save. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  const data = state.status === "ready" ? state.data : null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <BillingPageHeader
        title="Support access"
        description="Let the Revluma team see your dashboard, so we can check a fix or a new feature really works for your store without asking you for screenshots."
        actions={(
          <button type="button" onClick={() => void load()} className={ui.secondaryButton} disabled={state.status === "loading"}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            Refresh
          </button>
        )}
      />

      <section className={cn(panelClass, "p-5 sm:p-6")} aria-labelledby="support-access-title">
        {state.status === "loading" && (
          <div className="flex items-center gap-2 text-[13px] text-ink-muted" role="status">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading…
          </div>
        )}
        {state.status === "error" && (
          <div className="flex items-start gap-2 text-[13px] text-danger" role="alert">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <span>{state.message}</span>
          </div>
        )}
        {data && (
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 gap-3">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-wash">
                <LifeBuoy className="h-4 w-4 text-ink-soft" aria-hidden />
              </span>
              <div className="min-w-0">
                <h2 id="support-access-title" className="text-[14px] font-semibold text-ink">Revluma support access</h2>
                <p className={cn(ui.helper, "mt-1")}>
                  When this is on, the Revluma team can open a view of your dashboard for up to 4 hours at a time.
                  They see what you see, but they can&apos;t change anything, connect or disconnect stores, or make payments.
                  Every view is listed below.
                </p>
                {!canChange && <p className={cn(ui.helper, "mt-2")}>Only a workspace owner or admin can change this.</p>}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={data.enabled}
              aria-labelledby="support-access-title"
              disabled={saving || !canChange}
              onClick={() => void toggle(!data.enabled)}
              className={cn(
                "relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                ui.focusRing,
                data.enabled ? "border-brand-strong bg-brand-strong" : "border-line-strong bg-wash",
              )}
            >
              <span className={cn("inline-block h-5 w-5 rounded-full bg-white shadow transition-transform", data.enabled ? "translate-x-5" : "translate-x-0.5")} />
            </button>
          </div>
        )}
      </section>

      {data && (
        <section className={cn(panelClass, "p-5 sm:p-6")} aria-labelledby="support-views-title">
          <h2 id="support-views-title" className="text-[14px] font-semibold text-ink">Recent support views</h2>
          {data.recent_views.length === 0 ? (
            <p className={cn(ui.helper, "mt-2")}>The Revluma team hasn&apos;t opened your dashboard yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-line">
              {data.recent_views.map((view) => (
                <li key={view.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <Eye className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-ink">
                      {view.actor} <span className="font-normal text-ink-muted">· {view.reason}</span>
                    </p>
                    <p className={ui.helper}>
                      {formatWhen(view.opened_at)}
                      {view.active ? ` · open until ${formatWhen(view.ends_at)}` : ` · ended ${formatWhen(view.ends_at)}`}
                    </p>
                  </div>
                  {view.active && <span className={ui.badgeWarning}>Open now</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
};

export default SupportAccess;

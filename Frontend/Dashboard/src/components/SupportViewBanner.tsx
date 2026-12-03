import { useEffect, useState, type FC } from "react";
import { Eye } from "lucide-react";
import {
  SUPPORT_ENDED_EVENT,
  endSupportSession,
  getSupportSession,
  supportSessionEnded,
  type SupportSession,
} from "@/lib/support/supportMode";
import { useAuthStore } from "@/store/authStore";

/**
 * Shown on every page of a Revluma support view: whose dashboard this is,
 * who opened it, that nothing can be changed, and when it ends. When the
 * view ends (time up, revoked, or switched off by the merchant) the
 * dashboard is replaced by a short explanation.
 */

function minutesLeft(session: SupportSession, now = Date.now()): number {
  return Math.max(0, Math.ceil((session.expiresAt - now) / 60_000));
}

export function useSupportViewState(): { session: SupportSession | null; ended: boolean } {
  const [session, setSession] = useState<SupportSession | null>(() => getSupportSession());
  const [ended, setEnded] = useState<boolean>(() => supportSessionEnded());

  useEffect(() => {
    const onEnded = () => { setSession(null); setEnded(true); };
    window.addEventListener(SUPPORT_ENDED_EVENT, onEnded);
    // Re-check every 30 s: expiry ends the view even with no requests.
    const timer = window.setInterval(() => {
      const current = getSupportSession();
      setSession(current);
      if (!current && supportSessionEnded()) setEnded(true);
    }, 30_000);
    return () => { window.removeEventListener(SUPPORT_ENDED_EVENT, onEnded); window.clearInterval(timer); };
  }, []);

  return { session, ended };
}

export const SupportViewBanner: FC<{ session: SupportSession }> = ({ session }) => {
  const user = useAuthStore((s) => s.user);
  const workspace = user?.organization_memberships?.find((m) => m.organization_id === session.organizationId)?.organizations?.company_name;
  const left = minutesLeft(session);
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="support-view-banner"
      className="sticky top-0 z-[60] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-amber-500/40 bg-amber-100 px-4 py-2 text-center text-[12.5px] font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100"
    >
      <span className="inline-flex items-center gap-1.5">
        <Eye className="h-3.5 w-3.5" aria-hidden />
        Support view of {workspace ? `${workspace} (${session.email})` : session.email || "this workspace"}
      </span>
      <span aria-hidden>·</span>
      <span>Opened by {session.actor}</span>
      <span aria-hidden>·</span>
      <span>Nothing can be changed from here</span>
      <span aria-hidden>·</span>
      <span>Ends in {left} min</span>
      <button
        type="button"
        onClick={() => endSupportSession("ended")}
        className="ml-1 rounded border border-amber-700/40 px-2 py-0.5 text-[12px] font-semibold hover:bg-amber-200 dark:hover:bg-amber-900"
      >
        End view
      </button>
    </div>
  );
};

export const SupportViewEnded: FC = () => (
  <div className="flex min-h-screen items-center justify-center bg-background px-6">
    <div role="status" className="w-full max-w-sm text-center">
      <h1 className="text-base font-semibold text-t1">Support view ended</h1>
      <p className="mt-2 text-sm text-t2">
        The time ran out, it was ended from the admin console, or the merchant switched support access off.
        Open a new one from the admin console if you still need it.
      </p>
      <button
        type="button"
        onClick={() => window.location.replace("/dashboard/overview")}
        className="mt-5 inline-flex h-9 items-center justify-center rounded border border-border-md bg-bg-3 px-4 text-sm font-medium text-t1 transition-colors hover:border-border-hv"
      >
        Go to my own dashboard
      </button>
    </div>
  </div>
);

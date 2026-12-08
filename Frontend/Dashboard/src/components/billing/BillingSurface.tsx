import { useCallback, useEffect, useMemo, useState, type FC, type ReactNode } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { panelClass } from "@/components/billing/BillingPageHeader";
import {
  fetchBillingSnapshot, planById, planStateOf,
  type BillingSnapshot, type PlanDefinition, type PlanState, type SubscriptionSummary,
} from "@/lib/billing";
import { settingsUi as ui } from "@/lib/settingsStyles";
import { cn } from "@/lib/utils";

/**
 * One Billing surface, four regions.
 *
 * The reference this is modelled on — ChatGPT's own Billing panel — is a single
 * document that answers, in order: what am I on, how is it paid, what have I
 * been charged, and what appears on the paperwork. Revluma keeps the existing
 * four tabs for navigation, but they stop being four pages that each refetched
 * the same three facts and could disagree with each other.
 *
 * Everything below shares one snapshot. A failed request degrades one region and
 * offers one retry, rather than blanking the page.
 */

export interface BillingData {
  snapshot: BillingSnapshot | null;
  loading: boolean;
  /** True while a background refresh runs over data that is already on screen. */
  refreshing: boolean;
  reload: () => Promise<void>;
  planState: PlanState;
  plan: PlanDefinition | null;
  subscription: SubscriptionSummary | null;
}

/**
 * Loads the shared snapshot.
 *
 * `reload` deliberately does not clear the current snapshot, so a retry or a
 * post-action refresh never flashes skeletons over content the merchant is
 * reading.
 */
export function useBillingData(): BillingData {
  const [snapshot, setSnapshot] = useState<BillingSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const reload = useCallback(async () => {
    setRefreshing(true);
    try {
      setSnapshot(await fetchBillingSnapshot());
    } finally {
      setRefreshing(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const subscription = snapshot?.subscription ?? null;
  const plan = useMemo(() => planById(subscription?.plan) ?? null, [subscription?.plan]);

  return {
    snapshot,
    loading,
    refreshing,
    reload,
    planState: planStateOf(subscription),
    plan,
    subscription,
  };
}

/** A titled region of the billing document. */
export const BillingSection: FC<{
  id: string;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  testId?: string;
  className?: string;
}> = ({ id, title, description, action, children, testId, className }) => (
  <section aria-labelledby={`${id}-title`} data-testid={testId} className={cn(panelClass, "overflow-hidden", className)}>
    <div className="flex flex-col gap-1 border-b border-line px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <div className="min-w-0">
        <h2 id={`${id}-title`} className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{title}</h2>
        {description ? <p className="mt-0.5 text-[12.5px] leading-5 text-ink-muted">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
    {children}
  </section>
);

/**
 * A failed region, stated plainly with the one action that fixes it.
 *
 * Generic on purpose: "something went wrong" tells a merchant nothing, but
 * naming what is missing ("your card on file") tells them whether it matters.
 */
export const RegionError: FC<{ what: string; onRetry: () => void; busy?: boolean }> = ({ what, onRetry, busy }) => (
  <div role="alert" className="flex flex-col gap-3 px-5 py-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
    <p className="flex items-center gap-2 text-[13px] text-ink">
      <AlertCircle className="h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
      We couldn&rsquo;t load {what}.
    </p>
    <button type="button" onClick={onRetry} disabled={busy} className={ui.secondaryButton}>
      <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} aria-hidden="true" />
      Try again
    </button>
  </div>
);

/** Skeleton line sized like the text it stands in for, so nothing reflows. */
export const SkeletonLine: FC<{ w?: string; h?: string; className?: string }> = ({ w = "w-40", h = "h-3.5", className }) => (
  <span className={cn("block animate-pulse rounded bg-skeleton", w, h, className)} aria-hidden="true" />
);

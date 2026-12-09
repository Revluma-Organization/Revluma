import { createContext, useContext, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchSubscription } from "@/lib/billing";
import {
  snapshotFromBlock,
  snapshotFromSubscription,
  type SubscriptionSnapshot,
} from "@/lib/subscriptionState";

/**
 * The workspace's subscription state, refreshed whenever a gated request is
 * refused with 402.
 *
 * Two sources feed one piece of state:
 *
 *   1. `/billing/subscription` on load and on a slow interval — the authority.
 *   2. A `revluma:subscription-blocked` event, dispatched by the API client
 *      when any request comes back 402.
 *
 * The second exists because the first is a poll. A merchant whose trial lapsed
 * while they had the tab open should see the banner the moment their next
 * investigation is refused, not up to a minute later when the poll fires. It
 * also means a block anywhere in the app teaches the whole shell, without every
 * call site handling 402 itself.
 */

export const SUBSCRIPTION_BLOCKED_EVENT = "revluma:subscription-blocked";

/** Dispatched by `api.ts` when a request is refused with 402. */
export function announceSubscriptionBlock(status: number, body: unknown): void {
  const snapshot = snapshotFromBlock(status, body);
  if (!snapshot) return;
  try {
    window.dispatchEvent(new CustomEvent(SUBSCRIPTION_BLOCKED_EVENT, { detail: snapshot }));
  } catch {
    // CustomEvent can be unavailable in very old environments; the poll covers it.
  }
}

export function useSubscriptionState() {
  const query = useQuery({
    queryKey: ["subscription-state"],
    queryFn: fetchSubscription,
    // Billing state changes on human timescales (a trial ending, a charge
    // landing). Polling harder than this spends requests to learn nothing.
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const fromServer = snapshotFromSubscription(query.data);
  const [blocked, setBlocked] = useState<SubscriptionSnapshot | null>(null);

  useEffect(() => {
    const onBlocked = (event: Event) => {
      const detail = (event as CustomEvent<SubscriptionSnapshot>).detail;
      if (detail) setBlocked(detail);
    };
    window.addEventListener(SUBSCRIPTION_BLOCKED_EVENT, onBlocked);
    return () => window.removeEventListener(SUBSCRIPTION_BLOCKED_EVENT, onBlocked);
  }, []);

  // A fresh server answer that says the workspace is writable again clears a
  // stale block — paying should not require a page reload to un-stick the UI.
  useEffect(() => {
    if (fromServer && !fromServer.read_only && blocked) setBlocked(null);
  }, [fromServer, blocked]);

  return {
    snapshot: blocked ?? fromServer,
    isLoading: query.isLoading,
    /** Everything is assumed fine while loading; never flash a paywall at a paying merchant. */
    readOnly: (blocked ?? fromServer)?.read_only ?? false,
  };
}

export type WorkspaceSubscription = ReturnType<typeof useSubscriptionState>;

/**
 * The shell's subscription state, shared with pages.
 *
 * `DashboardLayout` owns the one `useSubscriptionState()` (one poll, one event
 * listener) and provides it here. Full-height pages such as Rev Intell cover the
 * shell banner, so they read this to explain the read-only state where the
 * merchant is actually looking. Outside the shell (tests, public pages) it is
 * `null`, which means "no evidence of a block": never flash a paywall.
 */
export const WorkspaceSubscriptionContext = createContext<WorkspaceSubscription | null>(null);

export function useWorkspaceSubscription(): WorkspaceSubscription | null {
  return useContext(WorkspaceSubscriptionContext);
}

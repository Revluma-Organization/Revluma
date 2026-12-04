// src/hooks/useIntegrationStates.ts
// Task 213 — live canonical integration states for the UI.
//
// Polls the product API (GET /stores/integration-states) with an adaptive
// cadence: every 15s while any store is actively moving (synchronizing or
// needs_attention), otherwise every 60s. Refetches on window focus and via
// the returned `refetch` (used after the OAuth callback). The store list is
// the source of truth — there is deliberately NO sessionStorage cache: a
// cached status can lie about a store that just synced, failed, or was
// revoked.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/authStore";
import {
  normalizeIntegrationState,
  type IntegrationState,
} from "@/lib/integrationState";

const IDLE_INTERVAL_MS = 60_000;
const ACTIVE_INTERVAL_MS = 15_000;
// Every status request answers or fails within this window, so the page
// never waits indefinitely for a verdict.
export const INTEGRATION_STATES_TIMEOUT_MS = 20_000;

// States that change without user interaction are worth polling faster.
const ACTIVE_STATES = new Set(["synchronizing", "needs_attention"]);

export interface UseIntegrationStates {
  states: IntegrationState[];
  byStoreId: Map<string, IntegrationState>;
  loading: boolean;
  error: boolean;
  lastFetchedAt: Date | null;
  refetch: (options?: { background?: boolean }) => Promise<IntegrationState[]>;
}

export function useIntegrationStates(): UseIntegrationStates {
  const [states, setStates] = useState<IntegrationState[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [lastFetchedAt, setLastFetchedAt] = useState<Date | null>(null);
  const activeRef = useRef(false);
  const organizationId = useAuthStore(state => state.user?.tenant_id || null);
  const requestRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  const inFlightRef = useRef<Promise<IntegrationState[]> | null>(null);
  const refetch = useCallback((options: { background?: boolean } = {}): Promise<IntegrationState[]> => {
    // A background poll or focus refresh never cancels a request that is still
    // running; it shares that answer. Cancelling it on every tick meant a slow
    // response could never arrive and the status stayed unresolved.
    if (options.background && inFlightRef.current) return inFlightRef.current;
    const promise = runFetch();
    inFlightRef.current = promise;
    void promise.finally(() => { if (inFlightRef.current === promise) inFlightRef.current = null; });
    return promise;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runFetch = async (): Promise<IntegrationState[]> => {
    const request = ++requestRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await api.get<{
        success: boolean;
        data: { contract_version: string; states: unknown[] };
      }>("/stores/integration-states", undefined, { signal: controller.signal, timeoutMs: INTEGRATION_STATES_TIMEOUT_MS });
      if (request !== requestRef.current || controller.signal.aborted || !mountedRef.current) return [];
      if (res.data?.success !== true || !Array.isArray(res.data.data?.states)) {
        throw new Error("Integration states response was invalid.");
      }
      // Fail-closed: invalid blocks are dropped (the store renders unknown),
      // never rendered as connected.
      const normalized = res.data.data.states
        .map(normalizeIntegrationState)
        .filter((s): s is IntegrationState => s !== null);
      activeRef.current = normalized.some((s) => ACTIVE_STATES.has(s.overall_status));
      setStates(normalized);
      setError(false);
      setLastFetchedAt(new Date());
      return normalized;
    } catch (error) {
      if (request !== requestRef.current || controller.signal.aborted || !mountedRef.current) return [];
      const status = typeof error === "object" && error !== null && "status" in error
        ? (error as { status?: unknown }).status : undefined;
      console.error("Failed to fetch integration states", { status });
      setError(true);
      return [];
    } finally {
      if (request === requestRef.current && mountedRef.current) setLoading(false);
    }
  };

  // Initial fetch + adaptive polling + refetch on focus. The first tick is
  // scheduled only AFTER the initial fetch resolves, so it already reflects
  // whether any store is actively moving (15s) or not (60s).
  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    let timer: number | undefined;
    setStates([]);
    setError(false);
    setLastFetchedAt(null);
    setLoading(true);
    const schedule = () => {
      if (!active) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(async () => {
        await refetch({ background: true });
        if (active) schedule();
      }, activeRef.current ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS);
    };
    void refetch().then(() => { if (active) schedule(); });

    const onFocus = () => { if (active) void refetch({ background: true }); };
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      mountedRef.current = false;
      requestRef.current += 1;
      abortRef.current?.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [refetch, organizationId]);

  const byStoreId = useMemo(
    () => new Map(states.map((s) => [s.store.id, s])),
    [states],
  );

  return { states, byStoreId, loading, error, lastFetchedAt, refetch };
}

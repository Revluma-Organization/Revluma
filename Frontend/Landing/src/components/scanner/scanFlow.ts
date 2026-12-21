// The public storefront scan, end to end: input normalisation that mirrors the
// backend (Backend/src/services/publicStorefrontScanService.js
// normalizeStoreDomain), the request with a hard timeout and cancel, and error
// classification so every failure has a clear title and a way forward.
import { useCallback, useEffect, useRef, useState } from "react";
import { resolveApiBase, type StoreScanReport } from "./scannerTypes";

/** The checks the backend runs, in the order it runs them. */
export const SCAN_CHECKS = [
  { id: "edge", name: "Storefront response", detail: "Server response time and Shopify signals", probe: "GET /" },
  { id: "cart", name: "Cart and checkout", detail: "Adds a live product to cart, then follows the checkout handoff", probe: "/cart/add.js" },
  { id: "pdp", name: "Product page buy box", detail: "Add to cart form, express wallets and variant pickers", probe: "PDP" },
  { id: "scripts", name: "Leftover app scripts", detail: "Third party tags and dead script endpoints", probe: "asyncLoad" },
  { id: "speed", name: "Mobile speed", detail: "Hero image loading and render blocking assets", probe: "LCP" },
  { id: "links", name: "Broken links", detail: "Navigation, collections and sitemap crawled for 404s", probe: "sitemap.xml" },
  { id: "catalog", name: "Catalog and AI discovery", detail: "Zero price variants, product schema and llms.txt", probe: "JSON-LD" },
] as const;

/** Rough pacing of the visible check list while the request runs. */
const STEP_MS = 2400;
/** The backend gives up on a storefront well before this. */
export const SCAN_TIMEOUT_MS = 60_000;

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export type DomainCheck = { ok: true; domain: string } | { ok: false; message: string };

/** Accepts what people paste (full URLs, paths, www, trailing dots) and returns the bare host. */
export function normalizeDomainInput(raw: string): DomainCheck {
  let value = raw.trim();
  if (!value) return { ok: false, message: "Enter your storefront domain, such as brand.com or store.myshopify.com." };
  if (value.length > 253) return { ok: false, message: "That address is too long to be a storefront domain." };
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  let host: string;
  try {
    const url = new URL(value);
    if (url.username || url.password || url.port) {
      return { ok: false, message: "Enter the public storefront address without a port or login." };
    }
    host = url.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return { ok: false, message: "That doesn't look like a web address. Try brand.com or store.myshopify.com." };
  }
  if (!HOST_RE.test(host) || /^\d+(\.\d+){3}$/.test(host) || host === "localhost") {
    return { ok: false, message: "Enter a public storefront domain, such as brand.com or store.myshopify.com." };
  }
  return { ok: true, domain: host };
}

export type ScanErrorKind = "invalid" | "unreachable" | "not_shopify" | "blocked" | "rate_limited" | "timeout" | "network" | "server";

export interface ScanError {
  kind: ScanErrorKind;
  title: string;
  message: string;
}

const ERROR_TITLES: Record<ScanErrorKind, string> = {
  invalid: "Check the domain",
  unreachable: "We couldn't reach that storefront",
  not_shopify: "That doesn't look like a Shopify store",
  blocked: "That address can't be scanned",
  rate_limited: "Scan limit reached for now",
  timeout: "The storefront took too long to answer",
  network: "The scanner is unreachable",
  server: "The scan didn't finish",
};

export function classifyScanError(status: number, code?: string | null, message?: string | null): ScanError {
  let kind: ScanErrorKind = "server";
  if (code === "INVALID_DOMAIN") kind = "invalid";
  else if (code === "NOT_A_SHOPIFY_STOREFRONT") kind = "not_shopify";
  else if (code === "STOREFRONT_UNREACHABLE") kind = "unreachable";
  else if (code === "FORBIDDEN_TARGET") kind = "blocked";
  else if (code === "RATE_LIMITED" || status === 429) kind = "rate_limited";
  else if (status === 504) kind = "timeout";
  const fallback: Record<ScanErrorKind, string> = {
    invalid: "Enter a public storefront domain, such as brand.com or store.myshopify.com.",
    unreachable: "The domain didn't respond. Check the spelling, or try the store's .myshopify.com address.",
    not_shopify: "The scanner only reads Shopify storefronts. Try the store's .myshopify.com address.",
    blocked: "That domain points to a private address.",
    rate_limited: "Too many scans from this network. Wait a few minutes, or try the sample store.",
    timeout: "Some stores answer slowly under load. Try again in a minute.",
    network: "Check your connection and try again.",
    server: "Something went wrong on our side. Try again in a moment.",
  };
  return { kind, title: ERROR_TITLES[kind], message: message?.trim() || fallback[kind] };
}

export type ScanPhase = "idle" | "scanning" | "done" | "error";

export interface ScanState {
  phase: ScanPhase;
  target: string | null;
  isSample: boolean;
  /** Index of the check shown as running; equals SCAN_CHECKS.length when all are done. */
  step: number;
  elapsedMs: number;
  report: StoreScanReport | null;
  error: ScanError | null;
}

const INITIAL: ScanState = { phase: "idle", target: null, isSample: false, step: -1, elapsedMs: 0, report: null, error: null };

/** Drives one scan at a time: start, cancel, timeout and the paced check list. */
function doneState(report: StoreScanReport): ScanState {
  return {
    phase: "done",
    target: report.store.domain,
    isSample: report.is_sample,
    step: SCAN_CHECKS.length,
    elapsedMs: report.duration_ms,
    report,
    error: null,
  };
}

export function useStoreScan(initialReport: StoreScanReport | null = null) {
  const [state, setState] = useState<ScanState>(() => (initialReport ? doneState(initialReport) : INITIAL));
  const controllerRef = useRef<AbortController | null>(null);
  const cancelledRef = useRef(false);
  const startedAtRef = useRef(0);

  useEffect(() => () => controllerRef.current?.abort(), []);

  // Elapsed clock and the paced check list. The last check stays "running"
  // until the response arrives, so the list never claims more than it knows.
  useEffect(() => {
    if (state.phase !== "scanning") return;
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - startedAtRef.current;
      setState((s) =>
        s.phase === "scanning"
          ? { ...s, elapsedMs: elapsed, step: Math.min(SCAN_CHECKS.length - 1, Math.floor(elapsed / STEP_MS)) }
          : s,
      );
    }, 200);
    return () => window.clearInterval(timer);
  }, [state.phase]);

  const start = useCallback(async (opts: { domain?: string; sample?: boolean; compareDomain?: string | null }) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    cancelledRef.current = false;
    startedAtRef.current = Date.now();
    const target = opts.sample ? "northbound-goods.myshopify.com" : opts.domain ?? null;
    setState({ phase: "scanning", target, isSample: Boolean(opts.sample), step: 0, elapsedMs: 0, report: null, error: null });

    const timeout = window.setTimeout(() => controller.abort(), SCAN_TIMEOUT_MS);
    try {
      const response = await fetch(`${resolveApiBase()}/public/store-scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          opts.sample
            ? { sample: true }
            : { domain: opts.domain, ...(opts.compareDomain ? { compareDomain: opts.compareDomain } : {}) },
        ),
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => null)) as
        | { success?: boolean; report?: StoreScanReport; error?: string; error_code?: string }
        | null;
      if (controllerRef.current !== controller) return;
      if (!response.ok || !payload?.success || !payload.report) {
        const error = classifyScanError(response.status, payload?.error_code, payload?.error);
        setState((s) => ({ ...s, phase: "error", error, elapsedMs: Date.now() - startedAtRef.current }));
        return;
      }
      const report = payload.report;
      setState((s) => ({
        ...s,
        phase: "done",
        report,
        target: report.store.domain,
        step: SCAN_CHECKS.length,
        elapsedMs: Date.now() - startedAtRef.current,
      }));
    } catch {
      if (controllerRef.current !== controller) return;
      if (cancelledRef.current) {
        setState(INITIAL);
        return;
      }
      const error = controller.signal.aborted
        ? classifyScanError(504, null, null)
        : { kind: "network" as const, title: ERROR_TITLES.network, message: "We couldn't reach the scanner. Check your connection and try again, or run the sample store." };
      setState((s) => ({ ...s, phase: "error", error, elapsedMs: Date.now() - startedAtRef.current }));
    } finally {
      window.clearTimeout(timeout);
    }
  }, []);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    controllerRef.current?.abort();
  }, []);

  /** Show a report that was loaded some other way (a saved /scan/<id> card). */
  const hydrate = useCallback((report: StoreScanReport) => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setState(doneState(report));
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setState(INITIAL);
  }, []);

  return { state, start, cancel, reset, hydrate };
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
}

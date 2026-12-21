import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, ArrowUpRight, Loader2, Plus, X } from "lucide-react";
import revlumaIcon from "@/assets/revluma-icon.png";
import {
  buildConnectUrl,
  persistScanContext,
  resolveApiBase,
  type StoreScanReport,
} from "@/components/scanner/scannerTypes";
import { normalizeDomainInput, useStoreScan } from "@/components/scanner/scanFlow";
import { ScanConsole } from "@/components/scanner/ScanConsole";
import { ScanFindings } from "@/components/scanner/ScanFindings";

declare global {
  interface Window {
    __REVLUMA_PRELOADED_SCAN__?: StoreScanReport;
  }
}

function extractScanIdFromPathname(): string | null {
  if (typeof window === "undefined") return null;
  const match = /^\/scan\/([a-z0-9][a-z0-9-]{2,79})\/?$/i.exec(window.location.pathname);
  if (match) return match[1].toLowerCase();
  const host = document.getElementById("revluma-scan");
  const attrId = host?.getAttribute("data-scan-id")?.trim().toLowerCase();
  return attrId && /^[a-z0-9][a-z0-9-]{2,79}$/.test(attrId) ? attrId : null;
}

function formatTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function cartProbeSummary(report: StoreScanReport): { value: string; note: string } {
  const probe = report.diagnostics?.cart_probe;
  if (!probe) return { value: "Not recorded", note: "This report has no cart probe data." };
  if (probe.status === "verified") {
    return {
      value: "Added to cart, reached checkout",
      note: probe.cleaned_up ? "Test cart was emptied afterwards." : "Anonymous one-off session.",
    };
  }
  if (probe.status === "skipped") return { value: "Skipped", note: "No public, in-stock variant to test with." };
  return {
    value: `Failed${probe.add_status ? ` (HTTP ${probe.add_status})` : ""}`,
    note: "Shoppers clicking add to cart may hit the same error.",
  };
}

const COVERS = [
  "Everything a shopper's browser can reach: pages, cart, checkout handoff, scripts, sitemap.",
  "A real add to cart on one in-stock product, then the cart is emptied.",
  "Product JSON, structured data and /llms.txt as search and AI shopping tools read them.",
];

const NEEDS_CONNECT = [
  "How many orders each leak actually cost you.",
  "Abandoned checkouts, refunds and customer patterns.",
  "Previewed fixes with rollback, and alerts when something breaks again.",
];

export function ScanApp({ initialReport = null }: { initialReport?: StoreScanReport | null } = {}) {
  const preloaded =
    initialReport || (typeof window !== "undefined" ? window.__REVLUMA_PRELOADED_SCAN__ || null : null);

  const { state, start, cancel, reset, hydrate } = useStoreScan(preloaded);
  const [domain, setDomain] = useState(preloaded?.store.domain ?? "");
  const [compareOn, setCompareOn] = useState(Boolean(preloaded?.compare_report));
  const [compareDomain, setCompareDomain] = useState(preloaded?.compare_report?.store.domain ?? "");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [savedError, setSavedError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);

  const report = state.report;
  const scanning = state.phase === "scanning";

  // /scan/<id> loads the saved card; /scan?shop=...&compare=... prefills the form.
  useEffect(() => {
    if (preloaded) return;
    const params = new URLSearchParams(window.location.search);
    const shop = params.get("shop")?.trim();
    const compare = params.get("compare")?.trim();
    if (shop) setDomain(shop);
    if (compare) {
      setCompareDomain(compare);
      setCompareOn(true);
    }
    const scanId = extractScanIdFromPathname();
    if (!scanId) return;
    let cancelled = false;
    setLoadingSaved(true);
    fetch(`${resolveApiBase()}/public/store-scan/${encodeURIComponent(scanId)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as { success?: boolean; report?: StoreScanReport; error?: string } | null;
        if (cancelled) return;
        if (!res.ok || !data?.success || !data.report) {
          setSavedError(data?.error || "We couldn't find that saved report. Run a fresh scan below.");
          return;
        }
        hydrate(data.report);
        setDomain(data.report.store.domain);
        if (data.report.compare_report) {
          setCompareDomain(data.report.compare_report.store.domain);
          setCompareOn(true);
        }
      })
      .catch(() => {
        if (!cancelled) setSavedError("We couldn't load that saved report right now. Run a fresh scan below.");
      })
      .finally(() => {
        if (!cancelled) setLoadingSaved(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    persistScanContext(report);
    if (!report?.scan_id || report === preloaded) return;
    try {
      window.history.replaceState(null, "", `/scan/${report.scan_id}`);
    } catch {
      /* history can be locked down in embeds and tests */
    }
  }, [report, preloaded]);

  useEffect(() => {
    if (state.phase === "error" && state.error?.kind === "invalid") {
      setFieldError(state.error.message);
      inputRef.current?.focus();
    }
  }, [state.phase, state.error]);

  useEffect(() => {
    if (state.phase !== "scanning" || window.innerWidth >= 1024) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    consoleRef.current?.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [state.phase]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const main = normalizeDomainInput(domain);
    if (!main.ok) {
      setFieldError(main.message);
      inputRef.current?.focus();
      return;
    }
    let rival: string | null = null;
    if (compareOn && compareDomain.trim()) {
      const check = normalizeDomainInput(compareDomain);
      if (!check.ok) {
        setCompareError(check.message);
        return;
      }
      if (check.domain === main.domain) {
        setCompareError("Pick a different store to compare against.");
        return;
      }
      rival = check.domain;
      setCompareDomain(rival);
    }
    setFieldError(null);
    setCompareError(null);
    setSavedError(null);
    setDomain(main.domain);
    void start({ domain: main.domain, compareDomain: rival });
  }

  function runSample() {
    setFieldError(null);
    setSavedError(null);
    void start({ sample: true });
  }

  function startOver() {
    reset();
    setDomain("");
    setCompareDomain("");
    setFieldError(null);
    setCompareError(null);
    try {
      window.history.replaceState(null, "", "/scan");
    } catch {
      /* ignore */
    }
    inputRef.current?.focus();
  }

  const connectHref = buildConnectUrl(report, "/auth/signup");
  const loginHref = buildConnectUrl(report, "/auth/login");

  return (
    <div className="min-h-screen bg-canvas">
      <header className="sp-topbar">
        <div className="mx-auto flex max-w-page items-center justify-between gap-3 px-5 py-3 sm:px-8">
          <a href="/" className="flex items-center gap-2.5 text-ink no-underline">
            <img src={revlumaIcon} alt="" width={28} height={28} className="rounded-lg" />
            <span className="font-headline text-[1.05rem] font-bold tracking-tight">Revluma</span>
          </a>
          <nav aria-label="Scanner" className="flex items-center gap-1 sm:gap-2">
            <a href={loginHref} className="scx-btn scx-btn--link px-3 text-[0.86rem] font-medium text-ink-soft">
              Sign in
            </a>
            <a href={connectHref} className="scx-btn scx-btn--dark">
              Connect Shopify
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>

      <main>
        <div className="sp-hero">
          <section aria-labelledby="scan-page-title" className="scx-section">
            <div className="mx-auto max-w-page px-5 sm:px-8">
              <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-14">
                <div className="min-w-0 lg:col-span-5 lg:pt-2">
                  <p className="scx-kicker">Free storefront scanner</p>
                  <h1
                    id="scan-page-title"
                    className="mt-4 font-headline text-[clamp(2rem,3.6vw,2.75rem)] font-bold leading-[1.04] tracking-[-0.035em] text-ink [text-wrap:balance]"
                  >
                    Check any Shopify store for <span className="text-indigo-brand">leaks shoppers hit.</span>
                  </h1>
                  <p className="mt-5 max-w-[34rem] text-[1rem] leading-relaxed text-ink-soft">
                    A 20-second pass over the live storefront: a real add to cart and checkout handoff, a crawl for dead
                    links, leftover app scripts, mobile speed and product data. Compare against a competitor if you
                    like.
                  </p>

                  {savedError && (
                    <p role="alert" className="mt-6 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[0.86rem] text-rose-800">
                      {savedError}
                    </p>
                  )}

                  <form onSubmit={submit} className="mt-8" noValidate>
                    <label htmlFor="scan-primary-domain" className="text-[0.82rem] font-semibold text-ink">
                      Shopify storefront domain
                    </label>
                    <div className={`scx-field mt-2 ${fieldError ? "scx-field--error" : ""}`}>
                      <span className="scx-field-prefix" aria-hidden="true">
                        https://
                      </span>
                      <input
                        id="scan-primary-domain"
                        ref={inputRef}
                        type="text"
                        value={domain}
                        onChange={(e) => {
                          setDomain(e.target.value);
                          if (fieldError) setFieldError(null);
                        }}
                        placeholder="yourstore.com"
                        autoComplete="url"
                        inputMode="url"
                        autoCapitalize="none"
                        spellCheck={false}
                        disabled={scanning}
                        aria-invalid={fieldError ? true : undefined}
                        aria-describedby="scan-primary-hint"
                        className="scx-input"
                      />
                      <button type="submit" disabled={scanning} className="scx-submit">
                        {scanning ? "Scanning..." : "Run free scan"}
                        {!scanning && <ArrowRight size={16} aria-hidden="true" />}
                      </button>
                    </div>
                    <p
                      id="scan-primary-hint"
                      role={fieldError ? "alert" : undefined}
                      className={`mt-2 min-h-[1.25rem] text-[0.82rem] ${fieldError ? "font-medium text-rose-700" : "text-ink-muted"}`}
                    >
                      {fieldError ?? "Custom domains and .myshopify.com addresses both work."}
                    </p>

                    {compareOn ? (
                      <div className="mt-4">
                        <div className="flex items-center justify-between">
                          <label htmlFor="scan-compare-domain" className="text-[0.82rem] font-semibold text-ink">
                            Compare against (optional)
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              setCompareOn(false);
                              setCompareError(null);
                            }}
                            className="sp-compare-toggle"
                          >
                            <X size={14} aria-hidden="true" />
                            Remove
                          </button>
                        </div>
                        <div className={`scx-field mt-2 min-h-[3rem] ${compareError ? "scx-field--error" : ""}`}>
                          <span className="scx-field-prefix" aria-hidden="true">
                            vs
                          </span>
                          <input
                            id="scan-compare-domain"
                            type="text"
                            value={compareDomain}
                            onChange={(e) => {
                              setCompareDomain(e.target.value);
                              if (compareError) setCompareError(null);
                            }}
                            placeholder="competitor.com"
                            inputMode="url"
                            autoCapitalize="none"
                            spellCheck={false}
                            disabled={scanning}
                            aria-invalid={compareError ? true : undefined}
                            aria-describedby={compareError ? "scan-compare-error" : undefined}
                            className="scx-input"
                          />
                        </div>
                        {compareError && (
                          <p id="scan-compare-error" role="alert" className="mt-2 text-[0.82rem] font-medium text-rose-700">
                            {compareError}
                          </p>
                        )}
                      </div>
                    ) : (
                      <button type="button" onClick={() => setCompareOn(true)} className="sp-compare-toggle mt-1">
                        <Plus size={15} aria-hidden="true" />
                        Compare against a competitor
                      </button>
                    )}
                  </form>

                  <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line pt-5 text-[0.86rem]">
                    <button type="button" onClick={runSample} disabled={scanning} className="scx-textlink">
                      Run sample store audit
                    </button>
                    <span className="text-ink-muted">No sign up. Results get a shareable link.</span>
                  </div>
                </div>

                <div ref={consoleRef} className="min-w-0 scroll-mt-24 lg:col-span-7">
                  {loadingSaved ? (
                    <div className="scx-console flex min-h-[22rem] flex-col items-center justify-center gap-3 p-8" aria-busy="true">
                      <Loader2 size={22} className="animate-spin text-indigo-brand" aria-hidden="true" />
                      <p className="text-[0.92rem] font-semibold text-ink">Loading saved report...</p>
                    </div>
                  ) : (
                    <ScanConsole state={state} onCancel={cancel} onRetry={() => state.target && void start({ domain: state.target })} onSample={runSample} onReset={startOver} />
                  )}
                  {report && (
                    <p className="mt-3 px-1 text-[0.78rem] text-ink-muted">
                      Scanned {formatTimestamp(report.scanned_at)}
                      {report.is_sample ? " · illustrative sample data" : ""}
                    </p>
                  )}
                </div>
              </div>

              <p className="sr-only" aria-live="polite">
                {state.phase === "done" && report
                  ? `Scan complete. ${report.store.domain} scored ${report.score} out of 100.`
                  : scanning
                    ? `Scanning ${state.target ?? "store"}.`
                    : ""}
              </p>

              {report && <MeasuredFacts report={report} />}
              {report?.compare_report && <CompareTable report={report} rival={report.compare_report} />}
              {report?.compare_error && !report.compare_report && (
                <p className="mt-8 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[0.86rem] text-amber-900">
                  The comparison store couldn't be scanned: {report.compare_error}
                </p>
              )}
              {report && <ScanFindings report={report} previewCount={null} showReceipts allowExport linkCard={false} />}
            </div>
          </section>
        </div>

        <section aria-labelledby="scope-heading" className="border-t border-line bg-white">
          <div className="mx-auto grid max-w-page gap-10 px-5 py-16 sm:px-8 lg:grid-cols-12 lg:gap-14 lg:py-20">
            <div className="lg:col-span-4">
              <h2 id="scope-heading" className="font-headline text-[1.6rem] font-bold leading-tight tracking-[-0.025em] text-ink">
                What a public scan can and can't tell you.
              </h2>
              <p className="mt-3 text-[0.92rem] leading-relaxed text-ink-soft">
                The scanner only sees what any shopper sees. Connecting Shopify adds the order data behind it.
              </p>
            </div>
            <div className="grid gap-8 sm:grid-cols-2 lg:col-span-8">
              <div>
                <p className="text-[0.82rem] font-semibold text-ink">Covered by this scan</p>
                <ul className="mt-3 space-y-3 text-[0.9rem] leading-relaxed text-ink-soft">
                  {COVERS.map((line) => (
                    <li key={line} className="border-t border-line pt-3">
                      {line}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="text-[0.82rem] font-semibold text-ink">Needs your Shopify connection</p>
                <ul className="mt-3 space-y-3 text-[0.9rem] leading-relaxed text-ink-soft">
                  {NEEDS_CONNECT.map((line) => (
                    <li key={line} className="border-t border-line pt-3">
                      {line}
                    </li>
                  ))}
                </ul>
                <a href={connectHref} className="scx-btn scx-btn--dark mt-6">
                  Start 7-day free trial
                  <ArrowUpRight size={14} aria-hidden="true" />
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

function MeasuredFacts({ report }: { report: StoreScanReport }) {
  const cart = cartProbeSummary(report);
  const scripts = report.diagnostics?.ghost_scripts;
  const crawl = report.diagnostics?.crawler;
  const ai = report.diagnostics?.ai_readability;
  const pdp = report.diagnostics?.pdp_audit;
  const facts = [
    { label: "Cart probe", value: cart.value, note: cart.note },
    {
      label: "Third party scripts",
      value: `${scripts?.external_hosts ?? 0} hosts, ${scripts?.dead_script_endpoints ?? 0} dead`,
      note: scripts?.vendors?.length ? `Seen: ${scripts.vendors.slice(0, 4).join(", ")}` : "No app vendors identified.",
    },
    {
      label: "Links crawled",
      value: `${crawl?.urls_sampled ?? 0} routes, ${crawl?.broken_count ?? 0} broken`,
      note: `Server response ${report.diagnostics?.performance?.ttfb_ms ?? report.store.ttfb_ms} ms`,
    },
    {
      label: "Checkout and AI readiness",
      value: pdp?.has_express_wallet ? "Express wallets found" : "No express wallets",
      note: `/llms.txt ${ai?.llms_txt_customized ? "customised" : ai?.llms_txt_present ? "default template" : "missing"}`,
    },
  ];
  return (
    <dl className="scx-reveal mt-10 grid overflow-hidden rounded-[1.1rem] border border-line bg-white sm:grid-cols-2 lg:mt-14 lg:grid-cols-4">
      {facts.map((f, i) => (
        <div
          key={f.label}
          className={`p-5 ${i > 0 ? "border-t border-line sm:border-t-0" : ""} ${i % 2 === 1 ? "sm:border-l" : ""} ${i >= 2 ? "sm:border-t lg:border-t-0" : ""} ${i > 0 ? "lg:border-l" : ""} border-line`}
        >
          <dt className="text-[0.76rem] font-medium text-ink-muted">{f.label}</dt>
          <dd className="mt-1 font-headline text-[1.02rem] font-semibold leading-snug text-ink">{f.value}</dd>
          <dd className="mt-1 text-[0.8rem] text-ink-muted">{f.note}</dd>
        </div>
      ))}
    </dl>
  );
}

function CompareTable({ report, rival }: { report: StoreScanReport; rival: StoreScanReport }) {
  type Row = { label: string; a: string; b: string; better?: "a" | "b" | null };
  const pick = (a: number, b: number, lowerWins = false): "a" | "b" | null =>
    a === b ? null : (lowerWins ? a < b : a > b) ? "a" : "b";
  const hostsA = report.diagnostics?.ghost_scripts?.external_hosts ?? 0;
  const hostsB = rival.diagnostics?.ghost_scripts?.external_hosts ?? 0;
  const rows: Row[] = [
    { label: "Storefront score", a: `${report.score}`, b: `${rival.score}`, better: pick(report.score, rival.score) },
    { label: "Critical findings", a: `${report.summary.critical}`, b: `${rival.summary.critical}`, better: pick(report.summary.critical, rival.summary.critical, true) },
    { label: "Server response", a: `${report.store.ttfb_ms} ms`, b: `${rival.store.ttfb_ms} ms`, better: pick(report.store.ttfb_ms, rival.store.ttfb_ms, true) },
    { label: "Third party script hosts", a: `${hostsA}`, b: `${hostsB}`, better: pick(hostsA, hostsB, true) },
    { label: "Cart probe", a: cartProbeSummary(report).value, b: cartProbeSummary(rival).value, better: null },
  ];
  return (
    <div className="scx-reveal mt-10 rounded-[1.1rem] border border-line bg-white p-5 sm:p-7">
      <h3 className="font-headline text-[1.2rem] font-bold tracking-[-0.015em] text-ink">Head-to-head benchmark</h3>
      <p className="mt-1 text-[0.86rem] text-ink-muted">Both stores were scanned in the same run. The better value is in green.</p>
      <div className="mt-4 overflow-x-auto">
        <table className="sp-table w-full min-w-[520px] border-collapse text-[0.88rem]">
          <thead>
            <tr className="border-b border-line text-[0.78rem] text-ink-muted">
              <th className="font-medium">Measure</th>
              <th className="font-semibold text-ink">{report.store.domain}</th>
              <th className="font-semibold text-ink">{rival.store.domain}</th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {rows.map((r) => (
              <tr key={r.label}>
                <td className="text-ink-soft">{r.label}</td>
                <td className={r.better === "a" ? "sp-better" : "text-ink"}>{r.a}</td>
                <td className={r.better === "b" ? "sp-better" : "text-ink"}>{r.b}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

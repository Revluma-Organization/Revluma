import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  Gauge,
  Globe,
  Link2,
  Loader2,
  RotateCw,
  ShieldAlert,
  ShoppingCart,
  Sparkles,
  Zap,
} from "lucide-react";
import revlumaIcon from "@/assets/revluma-icon.png";
import {
  PILLAR_META,
  buildConnectUrl,
  buildShareUrl,
  formatReceiptMarkdown,
  persistScanContext,
  resolveApiBase,
  type ScanCheck,
  type ScanPillarKey,
  type StoreScanReport,
} from "@/components/scanner/scannerTypes";

declare global {
  interface Window {
    __REVLUMA_PRELOADED_SCAN__?: StoreScanReport;
  }
}

type FilterTier = "all" | "critical" | "warning" | "pass";

const AUDIT_STAGES = [
  "Edge TTFB & Shopify signals",
  "Live /cart/add.js & /checkout handoff",
  "Flagship PDP buy-box & express wallets",
  "Ghost scripts & legacy asyncLoad tags",
  "Hero LCP & blocking head assets",
  "Navigation, catalog & sitemap 404 crawl",
  "JSON-LD schema, pricing & /llms.txt",
];

function extractScanIdFromPathname(): string | null {
  if (typeof window === "undefined") return null;
  const match = /^\/scan\/([a-z0-9][a-z0-9-]{2,79})\/?$/i.exec(window.location.pathname);
  if (match) return match[1].toLowerCase();
  const host = document.getElementById("revluma-scan");
  const attrId = host?.getAttribute("data-scan-id")?.trim().toLowerCase();
  return attrId && /^[a-z0-9][a-z0-9-]{2,79}$/.test(attrId) ? attrId : null;
}

function bandMeta(band: StoreScanReport["score_band"]) {
  if (band === "healthy") return { label: "Strong foundation", badge: "bg-emerald-100 text-emerald-900 border-emerald-200", color: "#059669" };
  if (band === "needs_attention") return { label: "Leaks detected", badge: "bg-amber-100 text-amber-900 border-amber-200", color: "#D97706" };
  return { label: "Immediate leaks", badge: "bg-rose-100 text-rose-900 border-rose-200", color: "#DC2626" };
}

function pillarBarTone(score: number): string {
  if (score >= 85) return "bg-emerald-500";
  if (score >= 65) return "bg-amber-500";
  return "bg-rose-500";
}

function formatUtcTimestamp(iso: string): string {
  try {
    const dt = new Date(iso);
    return `${dt.toISOString().replace("T", " ").slice(0, 19)} UTC`;
  } catch {
    return iso;
  }
}

function CheckReceiptCard({ check }: { check: ScanCheck }) {
  const [expanded, setExpanded] = useState(false);
  const Icon =
    check.status === "critical" ? ShieldAlert : check.status === "warning" ? AlertTriangle : CheckCircle2;
  const iconTone =
    check.status === "critical" ? "text-rose-600" : check.status === "warning" ? "text-amber-600" : "text-emerald-600";
  const pillTone =
    check.status === "critical"
      ? "bg-rose-100 text-rose-800"
      : check.status === "warning"
        ? "bg-amber-100 text-amber-900"
        : "bg-emerald-100 text-emerald-800";
  const statusLabel = check.status === "critical" ? "Critical" : check.status === "warning" ? "Warning" : "Passed";

  return (
    <li className="sc-receipt-row">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Icon size={17} className={`shrink-0 ${iconTone}`} aria-hidden="true" />
          <span className="text-[0.72rem] font-bold uppercase tracking-wider text-[#6E6C7A]">
            {check.category}
          </span>
        </div>
        <span className={`rounded-full px-2.5 py-0.5 text-[0.7rem] font-bold ${pillTone}`}>
          {statusLabel}
        </span>
      </div>

      <h3 className="mt-2 font-headline text-[1.02rem] font-bold leading-snug text-[#0C0A1D]">
        {check.title}
      </h3>
      <p className="mt-1.5 text-[0.87rem] leading-relaxed text-[#3F3D4E]">{check.detail}</p>

      {check.evidence_items.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {check.evidence_items.map((item) => (
            <code
              key={item}
              className="rounded-md border border-[#E8E6E1] bg-white px-2 py-0.5 text-[0.75rem] font-medium text-[#0C0A1D]"
            >
              {item}
            </code>
          ))}
        </div>
      )}

      {check.fix_hint && (
        <p className="mt-3 flex items-center gap-1.5 text-[0.8rem] font-semibold text-[#2B13CF]">
          <Sparkles size={13} aria-hidden="true" />
          {check.fix_hint}
        </p>
      )}

      {check.proof_receipt && (
        <div className="mt-3 border-t border-[#E8E6E1] pt-2.5">
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex cursor-pointer items-center gap-1 text-[0.76rem] font-semibold text-[#3F3D4E] hover:text-[#0C0A1D]"
          >
            {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            {expanded ? "Hide machine receipt" : "Inspect machine receipt"}
          </button>
          {expanded && (
            <pre className="mt-2 overflow-x-auto rounded-lg border border-[#E8E6E1] bg-white p-2.5 text-[0.72rem] leading-relaxed text-[#0C0A1D]">
              {JSON.stringify(check.proof_receipt, null, 2)}
            </pre>
          )}
        </div>
      )}
    </li>
  );
}

export function ScanApp({ initialReport = null }: { initialReport?: StoreScanReport | null } = {}) {
  const preloaded =
    initialReport || (typeof window !== "undefined" ? window.__REVLUMA_PRELOADED_SCAN__ || null : null);

  const [domain, setDomain] = useState(preloaded?.store?.domain || "");
  const [compareDomain, setCompareDomain] = useState(preloaded?.compare_report?.store?.domain || "");
  const [showCompareInput, setShowCompareInput] = useState(Boolean(preloaded?.compare_report));
  const [report, setReport] = useState<StoreScanReport | null>(preloaded);
  const [loadingPersisted, setLoadingPersisted] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [activeStep, setActiveStep] = useState(preloaded ? AUDIT_STAGES.length : -1);
  const [error, setError] = useState<string | null>(null);
  const [filterTier, setFilterTier] = useState<FilterTier>("all");
  const [filterPillar, setFilterPillar] = useState<ScanPillarKey | "all">("all");
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const domainInputRef = useRef<HTMLInputElement>(null);

  // Hydrate persisted /scan/<id> or ?shop= query parameter cleanly on mount
  useEffect(() => {
    if (preloaded) return;
    const scanId = extractScanIdFromPathname();
    const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const shopParam = params?.get("shop")?.trim();
    const compareParam = params?.get("compare")?.trim();
    if (shopParam && !domain) setDomain(shopParam);
    if (compareParam) {
      setCompareDomain(compareParam);
      setShowCompareInput(true);
    }

    if (!scanId) return;
    let cancelled = false;
    setLoadingPersisted(true);
    fetch(`${resolveApiBase()}/public/store-scan/${encodeURIComponent(scanId)}`)
      .then(async (res) => {
        const data = (await res.json().catch(() => null)) as
          | { success?: boolean; report?: StoreScanReport; error?: string }
          | null;
        if (cancelled) return;
        if (!res.ok || !data?.success || !data.report) {
          setError(data?.error || "Saved Store Leak Card not found. Run a fresh scan below.");
          return;
        }
        setReport(data.report);
        setDomain(data.report.store.domain);
        if (data.report.compare_report) {
          setCompareDomain(data.report.compare_report.store.domain);
          setShowCompareInput(true);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not retrieve saved Store Leak Card right now. Run a fresh audit below.");
      })
      .finally(() => {
        if (!cancelled) setLoadingPersisted(false);
      });

    return () => {
      cancelled = true;
    };
  }, [preloaded]);

  useEffect(() => {
    persistScanContext(report);
  }, [report]);

  useEffect(() => {
    if (!scanning) {
      setActiveStep(report ? AUDIT_STAGES.length : -1);
      return;
    }
    setActiveStep(0);
    const timer = window.setInterval(() => {
      setActiveStep((prev) => (prev < AUDIT_STAGES.length - 1 ? prev + 1 : prev));
    }, 850);
    return () => window.clearInterval(timer);
  }, [scanning, report]);

  const filteredChecks = useMemo(() => {
    if (!report) return [];
    return report.checks.filter((c) => {
      if (filterTier !== "all" && c.status !== filterTier) return false;
      if (filterPillar !== "all" && c.pillar !== filterPillar) return false;
      return true;
    });
  }, [report, filterTier, filterPillar]);

  async function executeScan({
    sample = false,
    overrideDomain,
    overrideCompare,
  }: {
    sample?: boolean;
    overrideDomain?: string;
    overrideCompare?: string;
  } = {}) {
    const target = (overrideDomain ?? domain).trim();
    const compareTarget = (overrideCompare ?? compareDomain).trim();

    if (!sample && !target) {
      setError("Enter a Shopify storefront domain such as brand.com or store.myshopify.com.");
      domainInputRef.current?.focus();
      return;
    }

    setError(null);
    setScanning(true);
    setFilterTier("all");
    setFilterPillar("all");
    setCopiedLink(false);
    setCopiedMd(false);

    try {
      const res = await fetch(`${resolveApiBase()}/public/store-scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          sample
            ? { sample: true }
            : {
                domain: target,
                ...(showCompareInput && compareTarget ? { compareDomain: compareTarget } : {}),
              },
        ),
      });
      const data = (await res.json().catch(() => null)) as
        | { success?: boolean; report?: StoreScanReport; error?: string }
        | null;

      if (!res.ok || !data?.success || !data.report) {
        setError(data?.error || "Unable to scan that storefront right now. Check the domain and try again.");
        setScanning(false);
        return;
      }

      setReport(data.report);
      if (typeof window !== "undefined" && data.report.scan_id) {
        try {
          window.history.replaceState(null, "", `/scan/${data.report.scan_id}`);
        } catch { /* ignore history restrictions in tests */ }
      }
    } catch {
      setError("Scanner request timed out or could not reach the API. Retry or load the interactive sample audit.");
    } finally {
      setScanning(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void executeScan({ sample: false });
  }

  async function handleCopyShareLink() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(buildShareUrl(report));
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2400);
    } catch {
      setCopiedLink(false);
    }
  }

  async function handleCopyMarkdown() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(formatReceiptMarkdown(report));
      setCopiedMd(true);
      window.setTimeout(() => setCopiedMd(false), 2400);
    } catch {
      setCopiedMd(false);
    }
  }

  function handleDownloadMarkdown() {
    if (!report) return;
    const blob = new Blob([formatReceiptMarkdown(report)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `revluma-audit-${report.store.domain}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = report ? circumference * (1 - report.score / 100) : circumference;
  const band = report ? bandMeta(report.score_band) : null;
  const shareUrl = report ? buildShareUrl(report) : "https://getrevluma.com/scan";
  const connectHref = buildConnectUrl(report, "/auth/signup");
  const loginHref = buildConnectUrl(report, "/auth/login");

  const cartProbe = report?.diagnostics?.cart_probe;
  const ghostScripts = report?.diagnostics?.ghost_scripts;
  const perfDiag = report?.diagnostics?.performance;
  const crawlDiag = report?.diagnostics?.crawler;
  const pdpDiag = report?.diagnostics?.pdp_audit;
  const aiDiag = report?.diagnostics?.ai_readability;

  return (
    <div className="sc-page-shell">
      <header className="sc-topbar">
        <div className="mx-auto flex max-w-[1200px] items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <a href="/" className="flex items-center gap-2.5 text-[#0C0A1D] no-underline">
              <img src={revlumaIcon} alt="Revluma" width={28} height={28} className="rounded-lg" />
              <span className="font-headline text-[1.02rem] font-bold tracking-tight">Revluma</span>
            </a>
            <span className="hidden rounded-full border border-[#DFDCF8] bg-[#F4F2FF] px-2.5 py-0.5 text-[0.72rem] font-semibold text-[#2B13CF] sm:inline-flex">
              Public Storefront Scanner
            </span>
          </div>

          <nav aria-label="Scanner navigation" className="flex items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => void executeScan({ sample: true })}
              disabled={scanning}
              className="hidden min-h-9 cursor-pointer items-center rounded-full border border-[#E8E6E1] bg-white px-3.5 text-[0.8rem] font-semibold text-[#0C0A1D] transition-colors hover:border-[#0C0A1D]/30 sm:inline-flex"
            >
              Sample Audit
            </button>
            <a
              href={loginHref}
              className="hidden min-h-9 items-center px-2.5 text-[0.84rem] font-medium text-[#3F3D4E] hover:text-[#0C0A1D] md:inline-flex"
            >
              Sign In
            </a>
            <a
              href={connectHref}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-[#2B13CF] px-4 text-[0.82rem] font-semibold text-white transition-colors hover:bg-[#1F06AC]"
            >
              Connect Shopify
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-[1200px] px-4 py-7 sm:px-6 sm:py-10">
        {/* Console Input */}
        <section className="sc-console p-5 sm:p-8 lg:p-10" aria-labelledby="scan-page-title">
          <div className="sc-console-grid" aria-hidden="true" />
          <div className="relative z-10 mx-auto max-w-[54rem]">
            <div className="text-center">
              <span className="inline-flex items-center gap-2 rounded-full border border-[#7460FF]/40 bg-[#2B13CF]/25 px-3 py-1 text-[0.72rem] font-bold uppercase tracking-wider text-[#C7BFFF]">
                <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                Zero OAuth &middot; Zero Login &middot; Live HTTP &amp; Checkout Path Audit
              </span>
              <h1
                id="scan-page-title"
                className="mt-4 font-headline text-[clamp(1.8rem,4.5vw,2.75rem)] font-bold leading-[1.08] tracking-[-0.03em] text-white [text-wrap:balance]"
              >
                Free 20-Second Storefront{" "}
                <span className="text-[#9E93FF]">Revenue Leak Scanner</span>
              </h1>
              <p className="mx-auto mt-3 max-w-[42rem] text-[0.95rem] leading-relaxed text-white/75">
                Probes live cart AJAX and checkout handoff, dead 404 navigation links, residual uninstalled app scripts, hero LCP traps, express wallets, and AI discoverability in seconds.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="mt-6 space-y-3" noValidate>
              <div className="grid gap-3 md:grid-cols-[1fr_auto]">
                <div className="sc-field">
                  <Globe size={17} className="shrink-0 text-white/50" aria-hidden="true" />
                  <span className="text-[0.86rem] font-medium text-white/45 select-none">https://</span>
                  <label htmlFor="scan-primary-domain" className="sr-only">
                    Primary Shopify store domain
                  </label>
                  <input
                    id="scan-primary-domain"
                    ref={domainInputRef}
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="yourstore.com or brand.myshopify.com"
                    inputMode="url"
                    spellCheck={false}
                    autoComplete="url"
                  />
                </div>

                <button type="submit" disabled={scanning} className="sc-primary-btn">
                  {scanning ? (
                    <>
                      <Loader2 size={17} className="animate-spin" aria-hidden="true" />
                      Auditing storefront...
                    </>
                  ) : (
                    <>
                      <Zap size={16} aria-hidden="true" />
                      Run Free Audit
                    </>
                  )}
                </button>
              </div>

              {showCompareInput && (
                <div className="sc-field">
                  <ArrowLeftRight size={16} className="shrink-0 text-[#C7BFFF]" aria-hidden="true" />
                  <span className="text-[0.82rem] font-semibold text-[#C7BFFF] select-none">vs</span>
                  <label htmlFor="scan-compare-domain" className="sr-only">
                    Competitor storefront domain (optional)
                  </label>
                  <input
                    id="scan-compare-domain"
                    type="text"
                    value={compareDomain}
                    onChange={(e) => setCompareDomain(e.target.value)}
                    placeholder="competitor.com (optional side-by-side benchmark)"
                    inputMode="url"
                    spellCheck={false}
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 pt-1 text-[0.82rem] text-white/70">
                <button
                  type="button"
                  onClick={() => setShowCompareInput((v) => !v)}
                  className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-[#C7BFFF] underline decoration-white/30 underline-offset-4 hover:text-white"
                >
                  <ArrowLeftRight size={13} aria-hidden="true" />
                  {showCompareInput ? "Hide competitor comparison" : "Compare against competitor"}
                </button>
                <span aria-hidden="true">&middot;</span>
                <button
                  type="button"
                  onClick={() => void executeScan({ sample: true })}
                  disabled={scanning}
                  className="cursor-pointer font-semibold text-white/90 underline decoration-white/30 underline-offset-4 hover:text-white"
                >
                  Load interactive Store Leak Card sample
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-400/45 bg-rose-500/15 px-4 py-3 text-left text-[0.86rem] text-rose-100"
                >
                  {error}
                </div>
              )}
            </form>

            {/* 7-stage telemetry pipeline */}
            <ol className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7" aria-label="Diagnostic pipeline stages">
              {AUDIT_STAGES.map((label, idx) => {
                const done = activeStep > idx;
                const current = scanning && activeStep === idx;
                return (
                  <li
                    key={label}
                    className={`sc-step-pill ${current ? "sc-step-pill--active" : ""} ${done ? "sc-step-pill--done" : ""}`}
                  >
                    <div className="flex items-center justify-between text-[0.68rem] font-bold uppercase tracking-wider text-white/55">
                      <span>0{idx + 1}</span>
                      {done ? (
                        <CheckCircle2 size={13} className="text-emerald-400" aria-hidden="true" />
                      ) : current ? (
                        <Loader2 size={13} className="animate-spin text-[#C7BFFF]" aria-hidden="true" />
                      ) : null}
                    </div>
                    <p className="mt-1 text-[0.73rem] font-medium leading-snug text-white/90">{label}</p>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        {loadingPersisted && !report && (
          <div className="sc-card mt-6 p-8 text-center" aria-busy="true">
            <Loader2 size={24} className="mx-auto animate-spin text-[#2B13CF]" />
            <p className="mt-2 text-[0.9rem] font-semibold text-[#0C0A1D]">Loading saved Store Leak Card...</p>
          </div>
        )}

        {/* Shareable Store Leak Card */}
        {report && band && (
          <section className="mt-7 space-y-6" aria-live="polite" aria-label="Storefront Audit Report">
            <div className="sc-card p-5 sm:p-7">
              <div className="flex flex-col gap-5 border-b border-[#E8E6E1] pb-5 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-center gap-5">
                  <div className="relative h-28 w-28 shrink-0">
                    <svg viewBox="0 0 108 108" className="h-28 w-28 -rotate-90" aria-hidden="true">
                      <circle cx="54" cy="54" r={radius} fill="none" stroke="#EAE7FA" strokeWidth="9" />
                      <circle
                        cx="54"
                        cy="54"
                        r={radius}
                        fill="none"
                        stroke={band.color}
                        strokeWidth="9"
                        strokeLinecap="round"
                        strokeDasharray={circumference}
                        strokeDashoffset={dashOffset}
                        className="sc-gauge-arc"
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="font-headline text-3xl font-bold tabular-nums leading-none text-[#0C0A1D]">
                        {report.score}
                      </span>
                      <span className="mt-0.5 text-[0.68rem] font-semibold uppercase tracking-wider text-[#6E6C7A]">
                        / 100
                      </span>
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[0.72rem] font-bold ${band.badge}`}>
                        {band.label}
                      </span>
                      {report.store.is_shopify && (
                        <span className="inline-flex items-center rounded-full border border-[#E8E6E1] bg-[#FBFAF8] px-2.5 py-0.5 text-[0.72rem] font-semibold text-[#3F3D4E]">
                          Shopify Verified
                        </span>
                      )}
                      {report.is_sample && (
                        <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[0.72rem] font-semibold text-indigo-900">
                          Sample Demonstration Card
                        </span>
                      )}
                    </div>
                    <h2 className="mt-1.5 truncate font-headline text-xl font-bold text-[#0C0A1D] sm:text-2xl">
                      {report.store.domain}
                    </h2>
                    <p className="mt-1 text-[0.82rem] text-[#6E6C7A] tabular-nums">
                      Scanned {formatUtcTimestamp(report.scanned_at)} &middot; {(report.duration_ms / 1000).toFixed(1)}s &middot; {report.store.scanned_products} products ({report.store.scanned_variants} variants)
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyShareLink()}
                    className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[#D4D0F5] bg-[#F4F2FF] px-4 text-[0.8rem] font-semibold text-[#2B13CF] transition-colors hover:bg-[#EAE6FF]"
                  >
                    {copiedLink ? <Check size={14} /> : <Link2 size={14} />}
                    {copiedLink ? "Share URL copied" : "Copy share URL"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyMarkdown()}
                    className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[#E8E6E1] bg-white px-3.5 text-[0.8rem] font-semibold text-[#0C0A1D] hover:bg-[#FBFAF8]"
                  >
                    {copiedMd ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                    {copiedMd ? "Copied" : "Copy Markdown"}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadMarkdown}
                    className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[#E8E6E1] bg-white px-3.5 text-[0.8rem] font-semibold text-[#0C0A1D] hover:bg-[#FBFAF8]"
                    title="Download Markdown audit receipt"
                  >
                    <Download size={14} />
                    Export
                  </button>
                  {!report.is_sample && (
                    <button
                      type="button"
                      onClick={() => void executeScan({ sample: false, overrideDomain: report.store.domain })}
                      disabled={scanning}
                      className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[#E8E6E1] bg-white px-3.5 text-[0.8rem] font-semibold text-[#0C0A1D] hover:bg-[#FBFAF8]"
                    >
                      <RotateCw size={14} />
                      Re-scan
                    </button>
                  )}
                </div>
              </div>

              {/* Permanent Receipt Bar */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E8E6E1] bg-[#FBFAF8] px-3.5 py-2 text-[0.78rem]">
                <span className="truncate font-mono text-[#3F3D4E]">
                  Permanent Store Leak Card: <strong className="text-[#0C0A1D]">{shareUrl}</strong>
                </span>
                <span className="text-[#6E6C7A] tabular-nums">
                  {report.summary.critical} Critical &middot; {report.summary.warning} Warning &middot; {report.summary.pass} Passed
                </span>
              </div>

              {/* 5 Weighted Diagnostic Pillars */}
              {report.pillars && (
                <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  {PILLAR_META.map((pillar) => {
                    const value = report.pillars?.[pillar.key] ?? 0;
                    const active = filterPillar === pillar.key;
                    return (
                      <button
                        key={pillar.key}
                        type="button"
                        onClick={() => setFilterPillar((prev) => (prev === pillar.key ? "all" : pillar.key))}
                        className={`cursor-pointer rounded-xl border p-3.5 text-left transition-all ${
                          active
                            ? "border-[#4438E8] bg-[#F4F2FF] ring-2 ring-[#4438E8]/20"
                            : "border-[#E8E6E1] bg-[#FBFAF8] hover:border-[#0C0A1D]/30"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[0.74rem] font-bold text-[#3F3D4E]">{pillar.shortLabel}</span>
                          <span className="font-headline text-base font-bold tabular-nums text-[#0C0A1D]">{value}</span>
                        </div>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E8E6E1]">
                          <div className={`h-full rounded-full ${pillarBarTone(value)}`} style={{ width: `${value}%` }} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Telemetry Proof Summary Grid */}
              <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="rounded-xl border border-[#E8E6E1] bg-[#FBFAF8] p-3.5">
                  <div className="flex items-center gap-2 text-[0.74rem] font-bold uppercase tracking-wider text-[#6E6C7A]">
                    <ShoppingCart size={14} className="text-[#2B13CF]" />
                    Live Cart &amp; Checkout Probe
                  </div>
                  <p className="mt-1.5 text-[0.9rem] font-bold text-[#0C0A1D]">
                    {cartProbe?.status === "verified"
                      ? `Verified (/cart/add.js -> 200 -> /checkout ${cartProbe.checkout_handoff_status || ""})`
                      : cartProbe?.status === "skipped"
                        ? "Skipped (no public positive variant exposed)"
                        : `Attention: ${cartProbe?.status || "unknown"} (HTTP ${cartProbe?.add_status || "err"})`}
                  </p>
                  <p className="mt-0.5 text-[0.78rem] text-[#6E6C7A]">
                    {cartProbe?.cleaned_up ? "Ephemeral session cart cleared after test" : "Anonymous single-session probe"}
                  </p>
                </div>

                <div className="rounded-xl border border-[#E8E6E1] bg-[#FBFAF8] p-3.5">
                  <div className="flex items-center gap-2 text-[0.74rem] font-bold uppercase tracking-wider text-[#6E6C7A]">
                    <FileCode2 size={14} className="text-[#2B13CF]" />
                    Ghost Scripts &amp; asyncLoad
                  </div>
                  <p className="mt-1.5 text-[0.9rem] font-bold text-[#0C0A1D] tabular-nums">
                    {ghostScripts?.external_hosts ?? 0} third-party hosts &middot; {ghostScripts?.async_load_urls ?? 0} asyncLoad URLs
                  </p>
                  <p className="mt-0.5 truncate text-[0.78rem] text-[#6E6C7A]">
                    {ghostScripts?.vendors && ghostScripts.vendors.length > 0
                      ? `Apps: ${ghostScripts.vendors.slice(0, 4).join(", ")}`
                      : "No heavy app footprint detected"}
                  </p>
                </div>

                <div className="rounded-xl border border-[#E8E6E1] bg-[#FBFAF8] p-3.5">
                  <div className="flex items-center gap-2 text-[0.74rem] font-bold uppercase tracking-wider text-[#6E6C7A]">
                    <Gauge size={14} className="text-[#2B13CF]" />
                    Mobile CWV, Links &amp; AI Ready
                  </div>
                  <p className="mt-1.5 text-[0.9rem] font-bold text-[#0C0A1D] tabular-nums">
                    TTFB {perfDiag?.ttfb_ms ?? report.store.ttfb_ms} ms &middot; {crawlDiag?.urls_sampled ?? 0} routes ({crawlDiag?.broken_count ?? 0} broken)
                  </p>
                  <p className="mt-0.5 text-[0.78rem] text-[#6E6C7A]">
                    /llms.txt: {aiDiag?.llms_txt_customized ? "Customized" : aiDiag?.llms_txt_present ? "Generic template" : "Missing"} &middot; Wallets: {pdpDiag?.has_express_wallet ? "Present" : "Not detected"}
                  </p>
                </div>
              </div>
            </div>

            {/* Side-by-Side Competitor Matrix (if compared) */}
            {report.compare_report && (
              <div className="sc-card p-5 sm:p-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="text-[0.72rem] font-bold uppercase tracking-wider text-[#2B13CF]">
                      Head-to-Head Benchmark
                    </span>
                    <h3 className="mt-0.5 font-headline text-lg font-bold text-[#0C0A1D]">
                      {report.store.domain} ({report.score}/100) vs {report.compare_report.store.domain} ({report.compare_report.score}/100)
                    </h3>
                  </div>
                  <a
                    href={buildShareUrl(report)}
                    className="inline-flex items-center gap-1 text-[0.8rem] font-semibold text-[#2B13CF] hover:underline"
                  >
                    Comparison saved on this card
                    <ExternalLink size={13} />
                  </a>
                </div>

                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[540px] border-collapse text-left text-[0.85rem]">
                    <thead>
                      <tr className="border-b border-[#E8E6E1] text-[0.74rem] uppercase tracking-wider text-[#6E6C7A]">
                        <th className="py-2 pr-4 font-bold">Audit Dimension</th>
                        <th className="py-2 pr-4 font-bold text-[#0C0A1D]">{report.store.domain}</th>
                        <th className="py-2 pr-4 font-bold text-[#0C0A1D]">{report.compare_report.store.domain}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E8E6E1] tabular-nums">
                      <tr>
                        <td className="py-2.5 pr-4 font-semibold text-[#0C0A1D]">Overall Score</td>
                        <td className="py-2.5 pr-4 font-bold">{report.score}/100</td>
                        <td className="py-2.5 pr-4 font-bold">{report.compare_report.score}/100</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 pr-4 text-[#3F3D4E]">Edge TTFB</td>
                        <td className="py-2.5 pr-4">{report.store.ttfb_ms} ms</td>
                        <td className="py-2.5 pr-4">{report.compare_report.store.ttfb_ms} ms</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 pr-4 text-[#3F3D4E]">External App Scripts</td>
                        <td className="py-2.5 pr-4">{report.diagnostics?.ghost_scripts?.external_hosts ?? 0}</td>
                        <td className="py-2.5 pr-4">{report.compare_report.diagnostics?.ghost_scripts?.external_hosts ?? 0}</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 pr-4 text-[#3F3D4E]">Live Cart AJAX Probe</td>
                        <td className="py-2.5 pr-4">{report.diagnostics?.cart_probe?.status || "n/a"}</td>
                        <td className="py-2.5 pr-4">{report.compare_report.diagnostics?.cart_probe?.status || "n/a"}</td>
                      </tr>
                      <tr>
                        <td className="py-2.5 pr-4 text-[#3F3D4E]">Critical / Warning Checks</td>
                        <td className="py-2.5 pr-4">{report.summary.critical} / {report.summary.warning}</td>
                        <td className="py-2.5 pr-4">{report.compare_report.summary.critical} / {report.compare_report.summary.warning}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Findings & Evidence */}
            <div className="sc-card p-5 sm:p-7">
              <div className="flex flex-col gap-3 border-b border-[#E8E6E1] pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-headline text-lg font-bold text-[#0C0A1D]">
                    Verified Storefront Diagnostics
                  </h3>
                  <p className="text-[0.82rem] text-[#6E6C7A]">
                    Every finding lists raw endpoints, script hosts, and exact HTTP statuses recorded during this run.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(["all", "critical", "warning", "pass"] as const).map((tier) => {
                    const count =
                      tier === "all"
                        ? report.checks.length
                        : tier === "critical"
                          ? report.summary.critical
                          : tier === "warning"
                            ? report.summary.warning
                            : report.summary.pass;
                    const label =
                      tier === "all" ? "All" : tier === "critical" ? "Critical" : tier === "warning" ? "Warnings" : "Passed";
                    const selected = filterTier === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        onClick={() => setFilterTier(tier)}
                        className={`cursor-pointer rounded-full border px-3 py-1.5 text-[0.78rem] font-semibold tabular-nums ${
                          selected
                            ? "border-[#0C0A1D] bg-[#0C0A1D] text-white"
                            : "border-[#E8E6E1] bg-[#FBFAF8] text-[#3F3D4E] hover:border-[#0C0A1D]/40"
                        }`}
                      >
                        {label} ({count})
                      </button>
                    );
                  })}
                  {filterPillar !== "all" && (
                    <button
                      type="button"
                      onClick={() => setFilterPillar("all")}
                      className="cursor-pointer rounded-full border border-[#D4D0F5] bg-[#F4F2FF] px-3 py-1.5 text-[0.76rem] font-semibold text-[#2B13CF]"
                    >
                      Clear pillar filter
                    </button>
                  )}
                </div>
              </div>

              <ul className="mt-5 grid gap-3.5 md:grid-cols-2">
                {filteredChecks.map((check) => (
                  <CheckReceiptCard key={check.id} check={check} />
                ))}
              </ul>

              {report.limitations && report.limitations.length > 0 && (
                <p className="mt-5 rounded-xl border border-[#E8E6E1] bg-[#FBFAF8] px-4 py-3 text-[0.8rem] leading-relaxed text-[#6E6C7A]">
                  <strong className="text-[#0C0A1D]">Scope &amp; Verification Boundary:</strong>{" "}
                  {report.limitations[0]}
                </p>
              )}

              {/* Primary Conversion CTA */}
              <div className="mt-6 flex flex-col items-start justify-between gap-4 rounded-2xl border border-[#CFC8FA] bg-gradient-to-br from-[#F5F3FF] via-white to-[#ECE8FF] p-5 sm:flex-row sm:items-center sm:p-6">
                <div className="max-w-[44rem]">
                  <span className="text-[0.72rem] font-bold uppercase tracking-wider text-[#2B13CF]">
                    Next Step: Quantify Exact Order Impact
                  </span>
                  <h3 className="mt-1 font-headline text-lg font-bold text-[#0C0A1D] sm:text-xl">
                    Connect Shopify (30s) to see exact $ at risk on these leaks from your real orders &amp; checkouts, and fix them in 1 click.
                  </h3>
                  <p className="mt-1 text-[0.83rem] text-[#3F3D4E]">
                    7-day free trial. Every theme/catalog adjustment previews before publish with instant rollback.
                  </p>
                </div>
                <a
                  href={connectHref}
                  className="inline-flex min-h-12 shrink-0 items-center gap-2 rounded-full bg-[#2B13CF] px-6 text-[0.9rem] font-semibold text-white shadow-md transition-colors hover:bg-[#1F06AC]"
                >
                  Connect Shopify Free
                  <ArrowUpRight size={16} aria-hidden="true" />
                </a>
              </div>
            </div>
          </section>
        )}

        {/* Why Live Storefront Probing Beats Guesswork */}
        <section className="sc-card mt-8 p-5 sm:p-7" aria-labelledby="compare-methods-heading">
          <span className="text-[0.72rem] font-bold uppercase tracking-wider text-[#2B13CF]">
            Architecture Comparison
          </span>
          <h2 id="compare-methods-heading" className="mt-1 font-headline text-xl font-bold text-[#0C0A1D]">
            Why live storefront probing outperforms AI guesswork and generic speed graders
          </h2>
          <div className="mt-5 grid gap-4 md:grid-cols-3">
            <div className="rounded-xl border border-[#DFDCF8] bg-[#F7F6FF] p-4">
              <p className="text-[0.82rem] font-bold text-[#2B13CF]">Revluma Live Storefront Scanner</p>
              <ul className="mt-2.5 space-y-2 text-[0.82rem] text-[#3F3D4E]">
                <li>Executes anonymous POST /cart/add.js + /cart.js + /checkout handoff probe</li>
                <li>Parses legacy Shopify asyncLoad ScriptTags &amp; flags 404 script endpoints</li>
                <li>Crawls nav, PDPs &amp; sitemap for live 404 ad drops</li>
                <li>Audits /llms.txt, Product JSON-LD offers, and express wallets</li>
                <li>Persists timestamped shareable Store Leak Cards (/scan/&lt;id&gt;)</li>
              </ul>
            </div>
            <div className="rounded-xl border border-[#E8E6E1] bg-[#FBFAF8] p-4">
              <p className="text-[0.82rem] font-bold text-[#0C0A1D]">General AI Chat Assistants</p>
              <ul className="mt-2.5 space-y-2 text-[0.82rem] text-[#6E6C7A]">
                <li>Cannot isolate session cookies to test /cart/add.js or /checkout redirects</li>
                <li>Cannot head-check third-party asyncLoad endpoints for silent 404s</li>
                <li>Frequently invents missing scripts or UX suggestions without proof</li>
                <li>No persistent URL card or side-by-side competitor telemetry table</li>
              </ul>
            </div>
            <div className="rounded-xl border border-[#E8E6E1] bg-[#FBFAF8] p-4">
              <p className="text-[0.82rem] font-bold text-[#0C0A1D]">Speed Graders &amp; Admin Helpers</p>
              <ul className="mt-2.5 space-y-2 text-[0.82rem] text-[#6E6C7A]">
                <li>Single-page Lighthouse scores miss broken variants or 422 selling-plan traps</li>
                <li>Admin assistants require owner OAuth login and cannot audit competitors</li>
                <li>No Shopify Catalog JSON zero-price or compare-at mismatch checks</li>
                <li>No cross-pillar revenue leak prioritization tied to order data</li>
              </ul>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

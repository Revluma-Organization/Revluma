import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Copy,
  Globe,
  Loader2,
  ShieldAlert,
  Sparkles,
  Zap,
} from "lucide-react";
import { SCANNER, SIGN_UP_URL } from "@/content";

export interface ScanCheck {
  id: string;
  category: string;
  status: "critical" | "warning" | "pass";
  title: string;
  detail: string;
  evidence_items: string[];
  fix_hint: string | null;
}

export interface StoreScanReport {
  scan_id: string;
  is_sample: boolean;
  scanned_at: string;
  duration_ms: number;
  store: {
    domain: string;
    title: string;
    is_shopify: boolean;
    ttfb_ms: number;
    scanned_products: number;
    scanned_variants: number;
  };
  score: number;
  score_band: "healthy" | "needs_attention" | "at_risk";
  summary: { critical: number; warning: number; pass: number };
  checks: ScanCheck[];
}

type FilterTier = "all" | "critical" | "warning" | "pass";

const SCAN_STAGES = [
  "Edge TTFB & Shopify check",
  "Catalog & zero-price variants",
  "Featured routes & 404 crawl",
  "Shipping & refund policies",
  "Leftover app scripts",
];

function resolveApiBase(): string {
  const configured = (import.meta.env.VITE_API_URL as string | undefined)?.trim();
  if (configured) return configured.replace(/\/$/, "");
  if (typeof window !== "undefined") {
    const winBase = (window as unknown as { REVLUMA_API_BASE?: string }).REVLUMA_API_BASE;
    if (winBase) return winBase.replace(/\/$/, "");
    if (["localhost", "127.0.0.1"].includes(window.location.hostname)) {
      return "http://localhost:8000/api/v1";
    }
  }
  return "https://api.getrevluma.com/api/v1";
}

function bandLabel(band: StoreScanReport["score_band"]) {
  if (band === "healthy") return { text: "Strong foundation", tone: "bg-emerald-100 text-emerald-800 border-emerald-200" };
  if (band === "needs_attention") return { text: "Leaks detected", tone: "bg-amber-100 text-amber-900 border-amber-200" };
  return { text: "Immediate leaks", tone: "bg-rose-100 text-rose-900 border-rose-200" };
}

function arcColor(band: StoreScanReport["score_band"]) {
  if (band === "healthy") return "#059669";
  if (band === "needs_attention") return "#D97706";
  return "#DC2626";
}

export function StorefrontScannerSection({ id = "live-scan" }: { id?: string }) {
  const [domain, setDomain] = useState("");
  const [scanning, setScanning] = useState(false);
  const [activeStep, setActiveStep] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<StoreScanReport | null>(null);
  const [filter, setFilter] = useState<FilterTier>("all");
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!scanning) {
      setActiveStep(report ? SCAN_STAGES.length : -1);
      return;
    }
    setActiveStep(0);
    const idTimer = window.setInterval(() => {
      setActiveStep((prev) => (prev < SCAN_STAGES.length - 1 ? prev + 1 : prev));
    }, 650);
    return () => window.clearInterval(idTimer);
  }, [scanning, report]);

  const filteredChecks = useMemo(() => {
    if (!report) return [];
    if (filter === "all") return report.checks;
    return report.checks.filter((c) => c.status === filter);
  }, [report, filter]);

  async function runScan({ sample = false }: { sample?: boolean } = {}) {
    const trimmed = domain.trim();
    if (!sample && !trimmed) {
      setError("Enter your storefront domain such as brand.com or store.myshopify.com.");
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setScanning(true);
    setFilter("all");
    setCopied(false);

    try {
      const response = await fetch(`${resolveApiBase()}/public/store-scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sample ? { sample: true } : { domain: trimmed }),
      });
      const payload = (await response.json().catch(() => null)) as
        | { success?: boolean; report?: StoreScanReport; error?: string }
        | null;

      if (!response.ok || !payload?.success || !payload.report) {
        setError(payload?.error || "We could not reach that storefront right now. Check the domain and try again.");
        setScanning(false);
        return;
      }

      setReport(payload.report);
    } catch {
      setError("Could not reach the audit scanner right now. Try the interactive sample or retry in a moment.");
    } finally {
      setScanning(false);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    void runScan({ sample: false });
  }

  async function handleCopySummary() {
    if (!report) return;
    const summaryText = [
      `Revluma Storefront Audit: ${report.store.domain}`,
      `Storefront Hygiene Index: ${report.score}/100 (${report.summary.critical} critical, ${report.summary.warning} warnings)`,
      ...report.checks
        .filter((c) => c.status !== "pass")
        .map((c) => `- [${c.status.toUpperCase()}] ${c.title}`),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(summaryText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      setCopied(false);
    }
  }

  const radius = 38;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = report ? circumference * (1 - report.score / 100) : circumference;
  const connectUrl = report
    ? `${SIGN_UP_URL}?shop=${encodeURIComponent(report.store.domain)}`
    : SIGN_UP_URL;

  return (
    <section
      id={id}
      aria-labelledby="scanner-heading"
      className="sc-section py-16 sm:py-20 lg:py-24"
    >
      <div className="mx-auto max-w-page px-5 sm:px-8">
        <div className="sc-stage p-6 sm:p-10 lg:p-12">
          <div className="sc-grid-bg" aria-hidden="true" />

          <div className="relative z-10 mx-auto max-w-[46rem] text-center">
            <span className="sc-eyebrow">
              <span className="sc-ping sc-pulse-ring" aria-hidden="true" />
              {SCANNER.eyebrow}
            </span>

            <h2
              id="scanner-heading"
              className="mt-5 font-headline text-[clamp(1.85rem,6vw,2.9rem)] font-bold leading-[1.06] tracking-[-0.03em] text-white [font-synthesis:none] [text-wrap:balance]"
            >
              <span>{SCANNER.headline.lead} </span>
              <span className="text-[#9E93FF]">{SCANNER.headline.accent}</span>
            </h2>

            <p className="mx-auto mt-3.5 max-w-[38rem] text-[0.98rem] leading-relaxed text-white/75 sm:text-[1.03rem]">
              {SCANNER.description}
            </p>

            <form onSubmit={handleSubmit} className="mx-auto mt-7 max-w-[38rem]" noValidate>
              <div className="sc-input-shell">
                <div className="sc-input-row">
                  <Globe size={17} className="shrink-0 text-white/50" aria-hidden="true" />
                  <span className="sc-proto" aria-hidden="true">https://</span>
                  <label htmlFor="scanner-domain-input" className="sr-only">
                    Shopify storefront domain
                  </label>
                  <input
                    id="scanner-domain-input"
                    ref={inputRef}
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="yourstore.myshopify.com"
                    autoComplete="url"
                    inputMode="url"
                    spellCheck={false}
                    className="sc-input"
                  />
                </div>
                <button
                  type="submit"
                  disabled={scanning}
                  className="sc-submit"
                >
                  {scanning ? (
                    <>
                      <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                      Scanning store...
                    </>
                  ) : (
                    <>
                      <Zap size={15} aria-hidden="true" />
                      {SCANNER.cta}
                    </>
                  )}
                </button>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[0.82rem] text-white/65">
                <span>No login required</span>
                <span aria-hidden="true">&middot;</span>
                <span>Reads only public storefront pages</span>
                <span aria-hidden="true">&middot;</span>
                <button
                  type="button"
                  onClick={() => void runScan({ sample: true })}
                  disabled={scanning}
                  className="cursor-pointer font-semibold text-[#C7BFFF] underline decoration-white/30 underline-offset-4 transition-colors hover:text-white"
                >
                  {SCANNER.sampleButton}
                </button>
              </div>

              {error && (
                <div
                  role="alert"
                  className="mt-4 rounded-xl border border-rose-400/40 bg-rose-500/15 px-4 py-2.5 text-left text-[0.86rem] text-rose-100"
                >
                  {error}
                </div>
              )}
            </form>
          </div>

          {/* 5-step diagnostic stepper */}
          <ol className="sc-step-grid relative z-10 mt-8" aria-label="Scanner verification steps">
            {SCAN_STAGES.map((stage, idx) => {
              const isDone = activeStep > idx;
              const isCurrent = scanning && activeStep === idx;
              return (
                <li
                  key={stage}
                  className={`sc-step ${isCurrent ? "sc-step--active" : ""} ${isDone ? "sc-step--done" : ""}`}
                >
                  <div className="flex items-center justify-between text-[0.7rem] font-semibold uppercase tracking-wider text-white/55">
                    <span>0{idx + 1}</span>
                    {isDone ? (
                      <CheckCircle2 size={14} className="text-emerald-400" aria-hidden="true" />
                    ) : isCurrent ? (
                      <Loader2 size={14} className="animate-spin text-[#C7BFFF]" aria-hidden="true" />
                    ) : null}
                  </div>
                  <p className="mt-1.5 text-[0.8rem] font-medium leading-snug text-white/90">{stage}</p>
                </li>
              );
            })}
          </ol>

          {/* Interactive Audit Receipt */}
          {report && (
            <div className="sc-receipt sc-receipt-enter relative z-10" aria-live="polite">
              <div className="flex flex-col gap-5 border-b border-[#E8E6E1] pb-5 md:flex-row md:items-center md:justify-between">
                <div className="flex items-center gap-4">
                  <div className="relative h-24 w-24 shrink-0">
                    <svg viewBox="0 0 96 96" className="h-24 w-24 -rotate-90" aria-hidden="true">
                      <circle cx="48" cy="48" r={radius} fill="none" stroke="#EAE7FA" strokeWidth="8" />
                      <circle
                        cx="48"
                        cy="48"
                        r={radius}
                        fill="none"
                        stroke={arcColor(report.score_band)}
                        strokeWidth="8"
                        strokeLinecap="round"
                        strokeDasharray={circumference}
                        strokeDashoffset={dashOffset}
                        className="sc-gauge-arc"
                      />
                    </svg>
                    <div className="absolute inset-0 flex flex-col items-center justify-center">
                      <span className="font-headline text-2xl font-bold tabular-nums leading-none text-ink">
                        {report.score}
                      </span>
                      <span className="mt-0.5 text-[0.65rem] font-semibold uppercase tracking-wider text-ink-muted">
                        / 100
                      </span>
                    </div>
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[0.72rem] font-semibold ${bandLabel(report.score_band).tone}`}>
                        {bandLabel(report.score_band).text}
                      </span>
                      {report.is_sample && (
                        <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[0.72rem] font-semibold text-indigo-900">
                          Illustrative sample audit
                        </span>
                      )}
                    </div>
                    <h3 className="mt-1.5 truncate font-headline text-lg font-bold text-ink sm:text-xl">
                      {report.store.domain}
                    </h3>
                    <p className="mt-0.5 text-[0.82rem] text-ink-muted tabular-nums">
                      TTFB {report.store.ttfb_ms} ms &middot; {report.store.scanned_products} products &middot; {report.store.scanned_variants} variants &middot; audited in {(report.duration_ms / 1000).toFixed(1)}s
                    </p>
                  </div>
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
                      tier === "all" ? "All" : tier === "critical" ? "Critical" : tier === "warning" ? "Attention" : "Passed";
                    const selected = filter === tier;
                    return (
                      <button
                        key={tier}
                        type="button"
                        onClick={() => setFilter(tier)}
                        className={`cursor-pointer rounded-full border px-3 py-1.5 text-[0.78rem] font-semibold tabular-nums transition-colors ${
                          selected
                            ? "border-ink bg-ink text-white"
                            : "border-[#E8E6E1] bg-[#FBFAF8] text-ink-soft hover:border-ink/40"
                        }`}
                      >
                        {label} ({count})
                      </button>
                    );
                  })}
                </div>
              </div>

              <ul className="mt-5 grid gap-3 md:grid-cols-2">
                {filteredChecks.map((check) => {
                  const Icon =
                    check.status === "critical"
                      ? ShieldAlert
                      : check.status === "warning"
                        ? AlertTriangle
                        : CheckCircle2;
                  const iconColor =
                    check.status === "critical"
                      ? "text-rose-600"
                      : check.status === "warning"
                        ? "text-amber-600"
                        : "text-emerald-600";
                  const badgeTone =
                    check.status === "critical"
                      ? "bg-rose-100 text-rose-800"
                      : check.status === "warning"
                        ? "bg-amber-100 text-amber-900"
                        : "bg-emerald-100 text-emerald-800";
                  const badgeWord =
                    check.status === "critical" ? "Critical" : check.status === "warning" ? "Warning" : "Passed";

                  return (
                    <li key={check.id} className="sc-check-card">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Icon size={16} className={`shrink-0 ${iconColor}`} aria-hidden="true" />
                          <span className="text-[0.72rem] font-bold uppercase tracking-wider text-ink-muted">
                            {check.category}
                          </span>
                        </div>
                        <span className={`rounded-full px-2 py-0.5 text-[0.68rem] font-bold ${badgeTone}`}>
                          {badgeWord}
                        </span>
                      </div>

                      <h4 className="mt-2 font-headline text-[0.96rem] font-bold leading-snug text-ink">
                        {check.title}
                      </h4>
                      <p className="mt-1 text-[0.84rem] leading-relaxed text-ink-muted">{check.detail}</p>

                      {check.evidence_items.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {check.evidence_items.map((item) => (
                            <code
                              key={item}
                              className="rounded-md border border-[#E8E6E1] bg-white px-2 py-0.5 text-[0.73rem] font-medium text-ink"
                            >
                              {item}
                            </code>
                          ))}
                        </div>
                      )}

                      {check.fix_hint && (
                        <p className="mt-2.5 flex items-center gap-1.5 text-[0.78rem] font-semibold text-indigo-deep">
                          <Sparkles size={13} aria-hidden="true" />
                          {check.fix_hint}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>

              <div className="mt-6 flex flex-col items-start justify-between gap-3 rounded-xl border border-[#DFDCF8] bg-[#F4F2FF] p-4 sm:flex-row sm:items-center">
                <div>
                  <p className="text-[0.9rem] font-bold text-ink">
                    {report.is_sample
                      ? "Ready to run Revluma on your real Shopify orders and checkouts?"
                      : `Connect ${report.store.domain} to match these leaks against live orders and 1-click fixes.`}
                  </p>
                  <p className="mt-0.5 text-[0.8rem] text-ink-muted">
                    7-day free trial. Priority findings in seconds, human-confirmed changes with rollback.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleCopySummary()}
                    className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-[#D4D0F5] bg-white px-4 text-[0.82rem] font-semibold text-ink transition-colors hover:bg-[#FBFAF8]"
                  >
                    {copied ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                    {copied ? "Copied summary" : "Copy receipt"}
                  </button>
                  <a
                    href={connectUrl}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-full bg-indigo-brand px-5 text-[0.84rem] font-semibold text-white transition-colors hover:bg-indigo-deep"
                  >
                    Connect Store Free
                    <ArrowUpRight size={15} aria-hidden="true" />
                  </a>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

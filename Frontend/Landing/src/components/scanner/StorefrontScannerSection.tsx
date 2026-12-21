import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { SCANNER } from "@/content";
import { persistScanContext, type ScanCheck, type StoreScanReport } from "./scannerTypes";
import { normalizeDomainInput, useStoreScan } from "./scanFlow";
import { ScanConsole } from "./ScanConsole";
import { ScanFindings } from "./ScanFindings";

export type { ScanCheck, StoreScanReport };

export function StorefrontScannerSection({ id = "live-scan" }: { id?: string }) {
  const [domain, setDomain] = useState("");
  const [fieldError, setFieldError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const consoleRef = useRef<HTMLDivElement>(null);
  const { state, start, cancel, reset } = useStoreScan();
  const scanning = state.phase === "scanning";

  // On narrow screens the panel sits under the form: bring it into view when a scan starts.
  useEffect(() => {
    if (state.phase !== "scanning" || window.innerWidth >= 1024) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    consoleRef.current?.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
  }, [state.phase]);

  useEffect(() => {
    persistScanContext(state.report);
  }, [state.report]);

  // A server-side domain rejection belongs on the field, not in the panel.
  useEffect(() => {
    if (state.phase === "error" && state.error?.kind === "invalid") {
      setFieldError(state.error.message);
      inputRef.current?.focus();
    }
  }, [state.phase, state.error]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const check = normalizeDomainInput(domain);
    if (!check.ok) {
      setFieldError(check.message);
      inputRef.current?.focus();
      return;
    }
    setFieldError(null);
    setDomain(check.domain);
    void start({ domain: check.domain });
  }

  function runSample() {
    setFieldError(null);
    void start({ sample: true });
  }

  function startOver() {
    reset();
    setDomain("");
    setFieldError(null);
    inputRef.current?.focus();
  }

  const announce =
    state.phase === "scanning"
      ? `Scanning ${state.target ?? "store"}.`
      : state.phase === "done" && state.report
        ? `Scan complete. ${state.report.store.domain} scored ${state.report.score} out of 100 with ${state.report.summary.critical} critical findings.`
        : "";

  return (
    <section id={id} aria-labelledby="scanner-heading" className="scx-section">
      <div className="mx-auto max-w-page px-5 sm:px-8">
        <div className="grid grid-cols-1 items-start gap-10 lg:grid-cols-12 lg:gap-14">
          <div className="min-w-0 lg:col-span-5 lg:pt-4">
            <p className="scx-kicker">{SCANNER.kicker}</p>
            <h2
              id="scanner-heading"
              className="mt-4 font-headline text-[clamp(2rem,3.6vw,2.75rem)] font-bold leading-[1.04] tracking-[-0.035em] text-ink [text-wrap:balance]"
            >
              {SCANNER.headline.lead} <span className="text-indigo-brand">{SCANNER.headline.accent}</span>
            </h2>
            <p className="mt-5 max-w-[34rem] text-[1rem] leading-relaxed text-ink-soft">{SCANNER.description}</p>

            <form onSubmit={submit} className="mt-8" noValidate>
              <label htmlFor="scanner-domain-input" className="text-[0.82rem] font-semibold text-ink">
                Shopify storefront domain
              </label>
              <div className={`scx-field mt-2 ${fieldError ? "scx-field--error" : ""}`}>
                <span className="scx-field-prefix" aria-hidden="true">
                  https://
                </span>
                <input
                  id="scanner-domain-input"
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
                  aria-describedby="scanner-domain-hint"
                  className="scx-input"
                />
                <button type="submit" disabled={scanning} className="scx-submit">
                  {scanning ? "Scanning..." : SCANNER.cta}
                  {!scanning && <ArrowRight size={16} aria-hidden="true" />}
                </button>
              </div>
              <p
                id="scanner-domain-hint"
                role={fieldError ? "alert" : undefined}
                className={`mt-2 min-h-[1.25rem] text-[0.82rem] ${fieldError ? "font-medium text-rose-700" : "text-ink-muted"}`}
              >
                {fieldError ?? SCANNER.helper}
              </p>
            </form>

            <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-[0.84rem] font-medium text-ink-soft">
              {SCANNER.facts.map((fact) => (
                <li key={fact} className="flex items-center gap-2">
                  <span className="h-1 w-1 rounded-full bg-indigo-brand" aria-hidden="true" />
                  {fact}
                </li>
              ))}
            </ul>

            <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line pt-5 text-[0.86rem]">
              <button type="button" onClick={runSample} disabled={scanning} className="scx-textlink">
                {SCANNER.sampleButton}
              </button>
              <a href="/scan" className="scx-textlink inline-flex items-center gap-1">
                {SCANNER.fullScanner}
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </div>
          </div>

          <div ref={consoleRef} className="min-w-0 scroll-mt-28 lg:col-span-7">
            <ScanConsole
              state={state}
              onCancel={cancel}
              onRetry={() => state.target && void start({ domain: state.target })}
              onSample={runSample}
              onReset={startOver}
            />
          </div>
        </div>

        <p className="sr-only" aria-live="polite">
          {announce}
        </p>

        {state.phase === "done" && state.report && <ScanFindings report={state.report} />}
      </div>
    </section>
  );
}

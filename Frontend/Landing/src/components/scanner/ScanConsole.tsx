import { AlertTriangle, Check, Loader2, RotateCw, Square } from "lucide-react";
import { PILLAR_META, type StoreScanReport } from "./scannerTypes";
import { SCAN_CHECKS, formatSeconds, type ScanState } from "./scanFlow";

export const BAND_META: Record<StoreScanReport["score_band"], { label: string; dot: string; text: string }> = {
  healthy: { label: "Strong foundation", dot: "bg-emerald-500", text: "text-emerald-700" },
  needs_attention: { label: "Leaks detected", dot: "bg-amber-500", text: "text-amber-700" },
  at_risk: { label: "Immediate leaks", dot: "bg-rose-500", text: "text-rose-700" },
};

export function scoreTone(value: number) {
  if (value >= 85) return { bar: "bg-emerald-500", text: "text-emerald-700" };
  if (value >= 65) return { bar: "bg-amber-500", text: "text-amber-700" };
  return { bar: "bg-rose-500", text: "text-rose-700" };
}

interface ConsoleProps {
  state: ScanState;
  onCancel: () => void;
  onRetry: () => void;
  onSample: () => void;
  onReset: () => void;
}

/** The right-hand panel: the check list while idle or running, then the score, or a recoverable error. */
export function ScanConsole({ state, onCancel, onRetry, onSample, onReset }: ConsoleProps) {
  const { phase, target, step, elapsedMs, report, error } = state;
  const total = SCAN_CHECKS.length;
  const progress =
    phase === "done" ? 1 : phase === "scanning" ? Math.min(0.96, (step + 0.6) / total) : phase === "error" ? (step + 1) / total : 0;

  return (
    <div className="scx-console" data-phase={phase}>
      <div className="flex items-center justify-between gap-4 px-5 pb-4 pt-5 sm:px-6">
        <div className="min-w-0">
          <p className="text-[0.72rem] font-medium text-ink-muted">Scan target</p>
          <p
            className={`mt-0.5 truncate font-headline text-[1.05rem] font-semibold tracking-[-0.01em] ${
              target ? "text-ink" : "text-ink-faint"
            }`}
          >
            {target ?? "No store yet"}
          </p>
        </div>
        <StatusChip state={state} />
      </div>

      <div className="scx-track" aria-hidden="true">
        <div
          className={`scx-track-fill ${phase === "error" ? "scx-track-fill--error" : ""}`}
          style={{ transform: `scaleX(${progress})` }}
        />
      </div>

      {phase === "done" && report ? (
        <ScoreSummary report={report} />
      ) : phase === "error" && error ? (
        <div className="px-5 py-8 sm:px-6" role="alert">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <AlertTriangle size={17} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="font-headline text-[1.05rem] font-semibold text-ink">{error.title}</p>
              <p className="mt-1 text-[0.9rem] leading-relaxed text-ink-soft">{error.message}</p>
              <div className="mt-5 flex flex-wrap gap-2.5">
                {error.kind !== "invalid" && error.kind !== "blocked" && !state.isSample && target && (
                  <button type="button" onClick={onRetry} className="scx-btn scx-btn--dark">
                    <RotateCw size={14} aria-hidden="true" />
                    Try again
                  </button>
                )}
                <button type="button" onClick={onSample} className="scx-btn scx-btn--ghost">
                  Run the sample store
                </button>
                <button type="button" onClick={onReset} className="scx-btn scx-btn--link">
                  Start over
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <ol className="px-2 py-2 sm:px-3" aria-label="What the scan checks">
          {SCAN_CHECKS.map((check, idx) => {
            const running = phase === "scanning" && idx === step;
            const done = phase === "scanning" && idx < step;
            const waiting = phase === "scanning" && idx > step;
            return (
              <li
                key={check.id}
                className={`scx-row ${running ? "scx-row--running" : ""} ${waiting ? "scx-row--waiting" : ""} ${done ? "scx-row--done" : ""}`}
                aria-current={running ? "step" : undefined}
              >
                <span className="scx-glyph" aria-hidden="true">
                  {done ? (
                    <Check size={13} strokeWidth={2.6} />
                  ) : running ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <span className="text-[0.68rem] font-semibold tabular-nums">{idx + 1}</span>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.9rem] font-semibold text-ink">{check.name}</span>
                  <span className="block text-[0.8rem] leading-snug text-ink-muted">{check.detail}</span>
                </span>
                <code className="scx-probe">{check.probe}</code>
                <span className="sr-only">{done ? "done" : running ? "running" : "queued"}</span>
              </li>
            );
          })}
        </ol>
      )}

      <div className="flex min-h-[3.5rem] flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-[0.8rem] text-ink-muted sm:px-6">
        {phase === "scanning" ? (
          <>
            <span className="tabular-nums">
              Check {Math.min(step + 1, total)} of {total} &middot; {formatSeconds(elapsedMs)}
            </span>
            <button type="button" onClick={onCancel} className="scx-btn scx-btn--link">
              <Square size={11} fill="currentColor" aria-hidden="true" />
              Stop scan
            </button>
          </>
        ) : phase === "done" && report ? (
          <>
            <span className="tabular-nums">
              {report.store.scanned_products} products &middot; {report.store.scanned_variants} variants &middot; server{" "}
              {report.store.ttfb_ms} ms
            </span>
            <button type="button" onClick={onReset} className="scx-btn scx-btn--link">
              <RotateCw size={12} aria-hidden="true" />
              Scan another store
            </button>
          </>
        ) : phase === "error" ? (
          <span className="tabular-nums">Stopped after {formatSeconds(elapsedMs)}</span>
        ) : (
          <span>Every finding links to the request and response it came from.</span>
        )}
      </div>
    </div>
  );
}

function StatusChip({ state }: { state: ScanState }) {
  const map = {
    idle: { label: "Ready", cls: "scx-chip" },
    scanning: { label: "Scanning", cls: "scx-chip scx-chip--live" },
    done: { label: `Done in ${formatSeconds(state.report?.duration_ms ?? state.elapsedMs)}`, cls: "scx-chip scx-chip--done" },
    error: { label: "Stopped", cls: "scx-chip scx-chip--error" },
  } as const;
  const item = map[state.phase];
  return (
    <span className={item.cls}>
      <span className="scx-chip-dot" aria-hidden="true" />
      {item.label}
    </span>
  );
}

function ScoreSummary({ report }: { report: StoreScanReport }) {
  const band = BAND_META[report.score_band];
  const stats = [
    { label: "Critical", value: report.summary.critical, cls: "text-rose-700" },
    { label: "Attention", value: report.summary.warning, cls: "text-amber-700" },
    { label: "Passed", value: report.summary.pass, cls: "text-emerald-700" },
  ];
  return (
    <div className="scx-reveal px-5 pb-5 pt-5 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div>
          <p className="flex items-center gap-2 text-[0.78rem] font-semibold">
            <span className={`h-2 w-2 rounded-full ${band.dot}`} aria-hidden="true" />
            <span className={band.text}>{band.label}</span>
            {report.is_sample && <span className="font-medium text-ink-muted">&middot; Illustrative sample</span>}
          </p>
          <p className="mt-1 flex items-baseline gap-1.5">
            <span className="font-headline text-[3.4rem] font-bold leading-none tracking-[-0.04em] text-ink tabular-nums">
              {report.score}
            </span>
            <span className="text-[0.95rem] font-medium text-ink-muted">/ 100 storefront score</span>
          </p>
        </div>
        <dl className="flex gap-6">
          {stats.map((s) => (
            <div key={s.label}>
              <dt className="text-[0.72rem] font-medium text-ink-muted">{s.label}</dt>
              <dd className={`font-headline text-[1.5rem] font-bold leading-tight tabular-nums ${s.cls}`}>{s.value}</dd>
            </div>
          ))}
        </dl>
      </div>

      <div className="scx-meter mt-4" aria-hidden="true">
        <span className="scx-meter-marker" style={{ left: `${Math.max(0, Math.min(100, report.score))}%` }} />
      </div>
      <div className="relative mt-1.5 h-4 text-[0.68rem] font-medium tabular-nums text-ink-faint" aria-hidden="true">
        <span className="absolute left-0">0</span>
        <span className="absolute left-[65%] -translate-x-1/2">65</span>
        <span className="absolute left-[85%] -translate-x-1/2">85</span>
        <span className="absolute right-0">100</span>
      </div>

      {report.pillars && (
        <ul className="mt-5 space-y-2.5" aria-label="Score by area">
          {PILLAR_META.map((pillar) => {
            const value = report.pillars?.[pillar.key] ?? 0;
            const tone = scoreTone(value);
            return (
              <li key={pillar.key} className="grid grid-cols-[8.5rem_1fr_2.25rem] items-center gap-3 sm:grid-cols-[10rem_1fr_2.25rem]">
                <span className="truncate text-[0.82rem] font-medium text-ink-soft">{pillar.label}</span>
                <span className="h-1.5 overflow-hidden rounded-full bg-[#EFEDE8]">
                  <span className={`scx-bar block h-full rounded-full ${tone.bar}`} style={{ width: `${value}%` }} />
                </span>
                <span className={`text-right text-[0.82rem] font-semibold tabular-nums ${tone.text}`}>{value}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

import { useState } from "react";
import { Check, ChevronDown, CircleAlert, Circle, CircleSlash, Loader2, ShieldCheck } from "lucide-react";
import type { InvestigationStep, RevInvestigationMeta } from "@/lib/revStream";
import { formatPeriod, recordList, textValue } from "@/lib/revPresentation";

interface Props {
  steps: InvestigationStep[];
  investigation?: RevInvestigationMeta | null;
  streaming?: boolean;
  dark?: boolean;
  /** Live one-line progress while a turn is running; no card, no history. */
  compact?: boolean;
}

function StepIcon({ status }: { status: InvestigationStep["status"] }) {
  if (status === "completed") return <Check size={14} strokeWidth={2.5} color="currentColor" />;
  if (status === "running") return <Loader2 size={14} className="animate-spin" color="currentColor" />;
  if (status === "failed") return <CircleAlert size={14} color="#e02e2a" />;
  if (status === "skipped") return <CircleSlash size={13} color="currentColor" />;
  return <Circle size={10} color="currentColor" />;
}

export function InvestigationTimeline({ steps: originalSteps, investigation, streaming = false, dark = false, compact = false }: Props) {
  const [open, setOpen] = useState(false);
  const steps = recordList<InvestigationStep>(originalSteps);
  if (!steps.length) return null;
  if (compact) {
    // Progress copy names the check actually running right now (P4: honest
    // progress). Labels come from backend step metadata, never from a timer.
    const current = steps.find((step) => step.status === "running");
    // ChatGPT's live status line: shimmering secondary text (ShimmerText).
    return (
      <p role="status" aria-live="polite" aria-busy={streaming} className="rev-md" data-tone={dark ? "dark" : "light"}
        style={{ margin: 0, fontSize: "0.9375rem", lineHeight: 1.6 }}>
        <span className={streaming ? "rev-cg-shimmer" : undefined} style={streaming ? undefined : { color: "var(--cg-text-2)" }}>
          {current ? `${textValue(current.label) || "Checking your store"}\u2026` : "Investigation in progress\u2026"}
        </span>
      </p>
    );
  }
  const complete = steps.filter((step) => step.status === "completed").length;
  const failed = steps.filter((step) => step.status === "failed").length;
  // Sources the agent judged unnecessary are neither completed nor failed.
  const skipped = steps.filter((step) => step.status === "skipped").length;
  const considered = steps.length - skipped;
  const completeInvestigation = complete === considered && (!investigation?.status || investigation.status === "complete");
  const label = streaming ? "Investigating your store evidence"
    : failed ? "Investigation has failed checks"
    : completeInvestigation ? "Investigation complete" : "Investigation incomplete";

  // ChatGPT's reasoning disclosure: a quiet one-line toggle ("Thought for
  // 12s ›") that expands into the step list with a hairline rail.
  const border = dark ? "rgba(255,255,255,0.12)" : "rgba(13,13,13,0.10)";
  const muted = dark ? "#AFAFAF" : "#5D5D5D";
  const strong = dark ? "#FFFFFF" : "#0D0D0D";

  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-lg text-left"
        style={{ background: "transparent", color: muted, border: 0, padding: "2px 0", cursor: "pointer" }}
      >
        {streaming ? (
          <Loader2 size={14} className="animate-spin" color="currentColor" />
        ) : !completeInvestigation ? (
          <CircleAlert size={14} color="#e02e2a" />
        ) : (
          <ShieldCheck size={14} color="currentColor" />
        )}
        <span style={{ fontSize: "0.875rem", fontWeight: 500 }}>
          {label}
        </span>
        <span style={{ fontSize: "0.875rem", color: muted, marginLeft: 2 }}>
          {complete}/{considered} checks
          {failed ? ` · ${failed} unavailable` : ""}
          {skipped ? ` · ${skipped} not needed` : ""}
        </span>
        <ChevronDown
          size={14}
          color={muted}
          style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 150ms" }}
        />
      </button>
      {open && (
        <ol className="flex flex-col gap-0 pb-1 pt-1" style={{ listStyle: "none", margin: "4px 0 0 6px", paddingLeft: 14, borderLeft: `1px solid ${border}`, color: muted }}>
          {steps.map((step) => (
            <li key={step.id || step.tool} className="flex items-start gap-2.5 py-1.5">
              <span style={{ marginTop: 2 }}><StepIcon status={step.status} /></span>
              <div style={{ minWidth: 0 }}>
                <p style={{ margin: 0, fontSize: "0.875rem", color: strong, lineHeight: 1.45 }}>
                {textValue(step.label) || "Unnamed check"} <span style={{ color: muted }}>({textValue(step.status) || "unknown"})</span>
                </p>
                {step.detail && (
                  <p style={{ margin: "1px 0 0", fontSize: "0.8125rem", color: muted, lineHeight: 1.45 }}>
                    {textValue(step.detail)}
                  </p>
                )}
              </div>
            </li>
          ))}
          {investigation?.period?.start && (
            <li style={{ fontSize: "0.8125rem", color: muted, paddingTop: 6 }}>
              Reporting period: {formatPeriod(investigation.period)}
            </li>
          )}
        </ol>
      )}
    </div>
  );
}

export default InvestigationTimeline;

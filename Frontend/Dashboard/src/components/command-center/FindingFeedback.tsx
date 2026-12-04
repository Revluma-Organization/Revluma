import { useState } from "react";
import { Check, HelpCircle, X } from "lucide-react";
import { api } from "@/lib/api";
import { isSupportMode } from "@/lib/support/supportMode";
import { cn } from "@/lib/utils";
import { cc } from "./tokens";

export type FindingVerdict = "correct" | "incorrect" | "unsure";

const OPTIONS: { verdict: FindingVerdict; label: string; Icon: typeof Check }[] = [
  { verdict: "correct", label: "Yes, this is right", Icon: Check },
  { verdict: "incorrect", label: "No, this is wrong", Icon: X },
  { verdict: "unsure", label: "Not sure", Icon: HelpCircle },
];

/**
 * "Was this right?" Merchant answers measure each detector's precision; a
 * detector that is clearly wrong too often is switched off. Read-only for
 * support views.
 */
export function FindingFeedback({ findingId, initial = null }: { findingId: string; initial?: FindingVerdict | null }) {
  const [verdict, setVerdict] = useState<FindingVerdict | null>(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const readOnly = isSupportMode();

  const submit = async (next: FindingVerdict) => {
    if (readOnly || state === "saving") return;
    const previous = verdict;
    setVerdict(next);
    setState("saving");
    try {
      await api.post(`/funnel/findings/${encodeURIComponent(findingId)}/feedback`, { verdict: next });
      setState("saved");
    } catch {
      setVerdict(previous);
      setState("error");
    }
  };

  return (
    <section aria-labelledby={`feedback-${findingId}`} className="mt-5 rounded-xl border border-line bg-white/80 px-4 py-4">
      <h3 id={`feedback-${findingId}`} className="text-[11px] font-bold uppercase tracking-[0.1em] text-ink-tertiary">
        Was this finding right?
      </h3>
      <p className="mt-1 text-[12.5px] leading-relaxed text-slate-600">
        Your answer is used to measure how accurate each type of finding is for stores like yours.
      </p>
      <div role="group" aria-label="Was this finding right?" className="mt-3 flex flex-wrap gap-2">
        {OPTIONS.map(({ verdict: option, label, Icon }) => (
          <button
            key={option}
            type="button"
            aria-pressed={verdict === option}
            disabled={readOnly || state === "saving"}
            onClick={() => submit(option)}
            className={cn(
              "inline-flex min-h-9 items-center gap-1.5 rounded-[10px] border px-3 py-1.5 text-[12.5px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60",
              verdict === option ? "border-brand bg-veil text-brand-deeper" : "border-line bg-white text-ink hover:bg-workspace",
              cc.focus,
            )}
          >
            <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </div>
      <p role="status" aria-live="polite" className="mt-2 min-h-[1.25rem] text-[12px] text-slate-500">
        {readOnly
          ? "Feedback is not available in a support view."
          : state === "saved"
            ? "Thanks. Your answer was saved."
            : state === "error"
              ? "Your answer could not be saved. Try again."
              : ""}
      </p>
    </section>
  );
}

export default FindingFeedback;

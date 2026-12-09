import { useId, useState } from "react";
import { X } from "lucide-react";

/**
 * Thumbs-down follow-up (ChatGPT web: after a thumbs down, a "Tell us more"
 * card offers reason chips such as "Not factually correct" and "Didn't follow
 * instructions", with an optional comment). The down rating itself is already
 * saved when the card opens; the card only adds why. Closing it is free.
 */
export const REV_FEEDBACK_REASONS = [
  { id: "incorrect", label: "Not factually correct" },
  { id: "instructions", label: "Didn't follow instructions" },
  { id: "not_helpful", label: "Not helpful" },
  { id: "too_long", label: "Too long" },
  { id: "too_short", label: "Too short" },
  { id: "other", label: "Something else" },
] as const;

export type RevFeedbackReason = (typeof REV_FEEDBACK_REASONS)[number]["id"];
export const MAX_FEEDBACK_COMMENT = 1000;

export function RevFeedbackPanel({ onSubmit, onClose }: {
  /** Resolves true when the details were saved. */
  onSubmit: (reason: RevFeedbackReason, comment: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [reason, setReason] = useState<RevFeedbackReason | null>(null);
  const [comment, setComment] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | "error">("idle");
  const titleId = useId();
  const commentId = useId();

  const submit = async () => {
    if (!reason || status === "saving") return;
    setStatus("saving");
    const saved = await onSubmit(reason, comment.trim().slice(0, MAX_FEEDBACK_COMMENT));
    setStatus(saved ? "idle" : "error");
  };

  return (
    <section className="rev-feedback-panel" aria-labelledby={titleId} data-rev-feedback-panel=""
      onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}>
      <div className="flex items-start justify-between gap-3">
        <h3 id={titleId} className="m-0 text-[0.875rem] font-medium" style={{ color: "var(--cg-text)" }}>Tell us more</h3>
        <button type="button" onClick={onClose} aria-label="Close feedback" title="Close" className="rev-dialog-x -mr-1.5 -mt-1.5">
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      <div role="radiogroup" aria-label="What was wrong with this answer?" className="mt-2 flex flex-wrap gap-2">
        {REV_FEEDBACK_REASONS.map(option => (
          <button key={option.id} type="button" role="radio" aria-checked={reason === option.id}
            onClick={() => { setReason(current => (current === option.id ? null : option.id)); if (status === "error") setStatus("idle"); }}
            className="rev-feedback-chip">
            {option.label}
          </button>
        ))}
      </div>
      <label htmlFor={commentId} className="sr-only">Add details (optional)</label>
      <textarea id={commentId} value={comment} onChange={event => setComment(event.target.value)}
        maxLength={MAX_FEEDBACK_COMMENT} rows={2} placeholder="Add details (optional)"
        className="rev-feedback-comment" />
      {status === "error" && (
        <p role="alert" className="m-0 mt-2 text-[0.8125rem]" style={{ color: "var(--cg-danger)" }}>
          Your feedback could not be sent. Please try again.
        </p>
      )}
      <div className="mt-3 flex justify-end">
        <button type="button" onClick={() => void submit()} disabled={!reason || status === "saving"} className="rev-btn-primary">
          {status === "saving" ? "Sending…" : "Submit"}
        </button>
      </div>
    </section>
  );
}

export default RevFeedbackPanel;

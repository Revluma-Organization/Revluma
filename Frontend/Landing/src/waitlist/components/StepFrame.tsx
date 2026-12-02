import { useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, CloudOff, Loader2, RotateCw, type LucideIcon } from "lucide-react";
import type { SaveState } from "../useApplication";
import { ErrorSummary } from "./fields";

/**
 * One step of the application: heading (focused when the step opens so
 * screen readers announce it), the questions, then Back / save status /
 * Continue. Continue stays disabled while a save is in flight, and the save
 * status is announced politely.
 */
type Props = {
  step: number;
  total: number;
  title: string;
  icon: LucideIcon;
  description: ReactNode;
  errors: Record<string, string | undefined>;
  labels: Record<string, string>;
  showSummary: boolean;
  /** Changes on every failed Continue: the error summary takes focus then. */
  attemptKey: number;
  save: SaveState;
  onBack?: () => void;
  onContinue: () => void;
  continueLabel: string;
  /** Replaces "Step N of M" (the quick join is not a numbered step). */
  countLabel?: string;
  /** The button text while saving (default "Saving"). */
  busyLabel?: string;
  /** Shown where Back would be when there is no Back. */
  footStart?: ReactNode;
  /** Prefix for the heading id, so two frames never share one. */
  idBase?: string;
  children: ReactNode;
};

/** The round arrow chip from the auth and landing CTAs; the arrow slides through on hover. */
export function ArrowChip() {
  return (
    <span className="wl-chip" aria-hidden="true">
      <ArrowRight size={14} strokeWidth={2.4} />
      <ArrowRight size={14} strokeWidth={2.4} />
    </span>
  );
}

export function SaveStatus({ save }: { save: SaveState }) {
  let content: ReactNode = null;
  if (save.kind === "saving") {
    content = (
      <>
        <Loader2 className="wl-spin" size={15} strokeWidth={2.2} aria-hidden="true" />
        Saving…
      </>
    );
  } else if (save.kind === "saved") {
    content = (
      <>
        <Check size={15} strokeWidth={2.6} aria-hidden="true" />
        Saved
      </>
    );
  } else if (save.kind === "error") {
    content = (
      <>
        <CloudOff size={15} strokeWidth={2.2} aria-hidden="true" />
        {save.message}
      </>
    );
  }
  return (
    <p className={`wl-save wl-save--${save.kind}`} role="status" aria-live="polite">
      {content}
    </p>
  );
}

export function StepFrame({
  step,
  total,
  title,
  icon: Icon,
  description,
  errors,
  labels,
  showSummary,
  attemptKey,
  save,
  onBack,
  onContinue,
  continueLabel,
  countLabel,
  busyLabel = "Saving",
  footStart,
  idBase,
  children,
}: Props) {
  const titleId = `${idBase ?? `wl-step-${step}`}-title`;
  const heading = useRef<HTMLHeadingElement>(null);
  const summary = useRef<HTMLDivElement>(null);
  const saving = save.kind === "saving";
  const failed = save.kind === "error";
  const hasErrors = Object.values(errors).some(Boolean);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (attemptKey) summary.current?.focus();
    // Only a new failed attempt moves focus, never typing or blurring.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attemptKey]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!saving) onContinue();
  };

  return (
    <form className="wl-step" noValidate onSubmit={submit} aria-labelledby={titleId} aria-busy={saving || undefined}>
      <header className="wl-step__head">
        <div className="wl-step__badge-row">
          <span className="wl-step__badge" aria-hidden="true">
            <Icon size={20} strokeWidth={2} />
          </span>
          {countLabel ? (
            <p className="wl-step__count">{countLabel}</p>
          ) : (
            <p className="wl-step__count wl-step__count--step">
              Step {step} of {total}
            </p>
          )}
        </div>
        <h2 id={titleId} ref={heading} tabIndex={-1} className="wl-step__title">
          {title}
        </h2>
        <p className="wl-step__desc">{description}</p>
      </header>
      {showSummary && hasErrors ? <ErrorSummary errors={errors} labels={labels} summaryRef={summary} /> : null}
      <div className="wl-step__body">{children}</div>
      <footer className="wl-step__foot">
        {onBack ? (
          <button type="button" className="wl-btn wl-btn--ghost" onClick={onBack} disabled={saving}>
            <ArrowLeft size={16} strokeWidth={2.2} aria-hidden="true" />
            Back
          </button>
        ) : (
          (footStart ?? <span />)
        )}
        <div className="wl-step__go">
          <SaveStatus save={save} />
          <button type="submit" className="wl-btn wl-btn--primary" disabled={saving} aria-disabled={saving || undefined}>
            {saving ? (
              <>
                <Loader2 className="wl-spin" size={16} strokeWidth={2.4} aria-hidden="true" />
                {busyLabel}
              </>
            ) : failed ? (
              <>
                <RotateCw size={16} strokeWidth={2.4} aria-hidden="true" />
                Retry
              </>
            ) : (
              <>
                {continueLabel}
                <ArrowChip />
              </>
            )}
          </button>
        </div>
      </footer>
    </form>
  );
}

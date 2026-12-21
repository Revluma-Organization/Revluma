import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRight, Globe } from "lucide-react";
import { useReveal } from "@/useReveal";
import type { Grade } from "./copy";

/** Event the scan forms send; the scanner section (#live-scan) runs the scan. */
export const SCAN_EVENT = "revluma:scan";
export type ScanEventDetail = { domain: string };

const GRADE_LABEL: Record<Grade, string> = {
  verified: "Verified",
  calculated: "Calculated",
  hypothesis: "Hypothesis",
  unknown: "Unknown",
};

/** Rev's evidence grade, shown as a small stamped label. Text, not colour, carries the meaning. */
export function GradeChip({ grade, className = "" }: { grade: Grade; className?: string }) {
  return (
    <span className={`grade grade--${grade} ${className}`}>
      <span className="grade__dot" aria-hidden="true" />
      {GRADE_LABEL[grade]}
    </span>
  );
}

/** Section opener: mono index + eyebrow, then a serif title with an italic accent line. */
export function SectionHead({
  index,
  eyebrow,
  title,
  body,
  id,
  tone = "paper",
  align = "left",
}: {
  index?: string;
  eyebrow: string;
  title: { lead: string; accent: string };
  body?: ReactNode;
  id: string;
  tone?: "paper" | "night";
  align?: "left" | "center";
}) {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref);
  const dark = tone === "night";
  return (
    <div ref={ref} className={`s-head ${align === "center" ? "mx-auto text-center items-center" : ""}`}>
      <p className={`s-eyebrow ${dark ? "text-white/60" : "text-ink-muted"}`}>
        {index ? <span className={dark ? "text-accent-bright" : "text-accent"}>{index}</span> : null}
        {index ? <span className="s-eyebrow__rule" aria-hidden="true" /> : null}
        {eyebrow}
      </p>
      <h2 id={id} className={`s-title ${dark ? "text-white" : "text-ink"}`}>
        <span className="block">{title.lead}</span>{" "}
        <em className={`block ${dark ? "text-accent-bright" : "text-accent"}`}>{title.accent}</em>
      </h2>
      {body ? <p className={`s-body ${dark ? "text-white/70" : "text-ink-soft"}`}>{body}</p> : null}
    </div>
  );
}

/** Normalises what a merchant types ("https://Shop.com/products/x") to a bare host. */
export function normaliseDomain(raw: string) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#]/)[0];
}

const DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * The free-scan form. It hands the domain to the scanner section on this page,
 * which runs the real scan and shows the report there.
 */
export function ScanForm({
  label,
  placeholder,
  cta,
  tone = "paper",
  className = "",
}: {
  label: string;
  placeholder: string;
  cta: string;
  tone?: "paper" | "night";
  className?: string;
}) {
  const inputId = useId();
  const errorId = useId();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    const domain = normaliseDomain(value);
    if (!DOMAIN.test(domain)) {
      setError("Enter your store's domain, like yourstore.com or yourstore.myshopify.com.");
      return;
    }
    setError(null);
    setValue(domain);
    window.dispatchEvent(new CustomEvent<ScanEventDetail>(SCAN_EVENT, { detail: { domain } }));
  }

  return (
    <form onSubmit={submit} noValidate className={`scan-form scan-form--${tone} ${className}`}>
      <label htmlFor={inputId} className="sr-only">
        {label}
      </label>
      <div className="scan-form__shell">
        <Globe size={18} aria-hidden="true" className="scan-form__icon" />
        <input
          id={inputId}
          name="domain"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={placeholder}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError(null);
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="scan-form__input"
        />
        <button type="submit" className="btn btn--primary scan-form__submit">
          {cta}
          <ArrowRight size={16} aria-hidden="true" />
        </button>
      </div>
      <p id={errorId} role="alert" className="scan-form__error">
        {error}
      </p>
    </form>
  );
}

import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  ArrowUpRight, ChevronRight, CornerDownRight, Database, FlaskConical, HelpCircle, TriangleAlert,
} from "lucide-react";
import RevMarkdown from "@/components/rev/RevMarkdown";
import "./revChat.css";
import { CitationChip } from "@/components/rev/CitationChip";
import { RevVerifiedComparison } from "@/components/rev/RevVerifiedComparison";
import { RevMetricCards } from "@/components/rev/RevMetricCards";
import { RevStorefrontScanCard } from "@/components/rev/RevStorefrontScanCard";
import { parseVerifiedComparison } from "@/lib/revComparison";
import { deriveMetricCards } from "@/lib/revVisuals";
import { InvestigationTimeline } from "@/components/rev/InvestigationTimeline";
import type { EvidenceItem, RevAnswerPayload, RevFact, RevHypothesis, RevRecommendation, SpecialistsSummary, InvestigationStep } from "@/lib/revStream";

import {
  answerStatePill, answerConfidence, answerSections, coverageDisclosure, coverageText, coveredBy,
  deriveAnswerState, evidenceItemWellFormed, formatEvidenceValue, formatPeriod, formatTimestamp,
  freshnessText, normaliseRevAnswer, recordList, stepStatusWord, stringList, textValue, validationSucceeded,
} from "@/lib/revPresentation";
import { responseModeOf, type RevResponseMode } from "@/lib/revStream";

interface Props {
  payload: RevAnswerPayload;
  streaming?: boolean;
  evidenceOpen?: boolean;
  onOpenEvidence?: (evidenceId?: string) => void;
  onFollowUp?: (text: string) => void;
  dark?: boolean;
}

const DISCLOSURE_HEADING: CSSProperties = {
  margin: "0 0 2px", fontSize: "0.8125rem", fontWeight: 600, lineHeight: 1.5,
};
const DISCLOSURE_LINE: CSSProperties = { margin: 0, fontSize: "0.8125rem", lineHeight: 1.6 };

// Evidence-record verification badges mirror EvidencePanel's row logic
// exactly: "Verified" requires a clean validation block, a well-formed
// record, an available status and a usable value. Anything less keeps its
// honest weaker label — availability is never upgraded to verification.
const RECORD_STATUS_LABEL: Record<string, string> = {
  available: "Available — unverified",
  partial: "Partial",
  unavailable: "Unavailable",
  unsupported: "Not supported",
};

// Badge colours: ChatGPT design-system soft badges (Badge success / warning /
// danger / secondary). Text only carries meaning together with the label.
const RECORD_STATUS_COLOR: Record<string, { fg: string; bg: string }> = {
  available: { fg: "#008635", bg: "rgba(0,134,53,0.10)" },
  partial: { fg: "#b45309", bg: "rgba(224,138,0,0.12)" },
  unavailable: { fg: "#e02e2a", bg: "rgba(224,46,42,0.10)" },
  unsupported: { fg: "var(--cg-text-2)", bg: "var(--cg-a05)" },
};

// Finding-class badges. The classes are disjoint by construction — a row
// carries exactly one class badge.
const CLASS_BADGE = {
  calculated: { label: "Calculated", fg: "#0169cc", bg: "rgba(1,105,204,0.10)" },
  comparison: { label: "Comparison", fg: "#0169cc", bg: "rgba(1,105,204,0.10)" },
  hypothesis: { label: "Hypothesis", fg: "#b45309", bg: "rgba(224,138,0,0.12)" },
  unknown: { label: "Unknown", fg: "var(--cg-text-2)", bg: "var(--cg-a05)" },
} as const;

function Badge({ fg, bg, label }: { fg: string; bg: string; label: string }) {
  return (
    <span style={{
      fontSize: "0.75rem", lineHeight: "1.125rem", fontWeight: 500, color: fg, background: bg,
      padding: "1px 8px", borderRadius: 9999, whiteSpace: "nowrap",
    }}>
      {label}
    </span>
  );
}

/**
 * Section heading inside an answer: ChatGPT's h4 scale (1em, semibold,
 * 1.5 line height) — a quiet label, never decorative uppercase.
 */
function SectionHeading({ title, count, action }: {
  icon?: ReactNode; title: string; count?: number; muted?: string; action?: ReactNode;
}) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 32 }}>
      <h3 style={{ margin: 0, fontSize: "1em", lineHeight: 1.5, fontWeight: 600, color: "var(--cg-text)" }}>
        {typeof count === "number" ? `${title} (${count})` : title}
      </h3>
      {action ? <div style={{ marginLeft: "auto" }}>{action}</div> : null}
    </div>
  );
}

/**
 * One retrieved evidence record in the ledger. Every field renders only from
 * the record itself: a missing value reads "Unavailable" (formatEvidenceValue
 * never renders a zero for a null), a missing timestamp reads "Not supplied
 * or invalid", and limitations render verbatim or not at all.
 */
function EvidenceLedgerRow({ item, comparison, validated, onOpen }: {
  item: EvidenceItem; comparison: boolean; validated: boolean;
  dark?: boolean; strong?: string; muted?: string; border?: string;
  onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const usable = !formatEvidenceValue(item).startsWith("Unavailable");
  const verified = validated && evidenceItemWellFormed(item) && item.status === "available" && usable;
  const knownStatus = typeof item.status === "string" && Object.prototype.hasOwnProperty.call(RECORD_STATUS_LABEL, item.status) ? item.status : null;
  const status = knownStatus ? (verified ? RECORD_STATUS_COLOR.available : knownStatus === "available" ? RECORD_STATUS_COLOR.partial : RECORD_STATUS_COLOR[knownStatus]) : RECORD_STATUS_COLOR.unsupported;
  const statusLabel = verified ? "Verified" : knownStatus ? RECORD_STATUS_LABEL[knownStatus] : "Unverified";
  const limitations = stringList(item.limitations);
  const freshness = freshnessText(item.freshness);
  const coverage = coverageText(item.coverage);
  const stale = textValue(item.freshness?.state).toLowerCase() === "stale";
  const detail: CSSProperties = { margin: 0, fontSize: "0.875rem", lineHeight: 1.6, color: "var(--cg-text-2)" };
  const label: CSSProperties = { color: "var(--cg-text)", fontWeight: 600 };
  return (
    <div data-rev-ledger-row="" style={{ borderBottom: "1px solid var(--cg-border)" }}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={`${textValue(item.label) || "Evidence record"} — ${statusLabel}${comparison ? ", comparison period" : ""}. ${open ? "Collapse" : "Expand"} details.`}
        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left"
        style={{ padding: "10px 0", background: "transparent", border: 0, cursor: "pointer", color: "inherit" }}
      >
        <ChevronRight size={14} aria-hidden="true" style={{ color: "var(--cg-text-3)", flexShrink: 0, transform: open ? "rotate(90deg)" : "none", transition: "transform 150ms ease" }} />
        <div style={{ flex: "1 1 12rem", minWidth: 0 }}>
          <p style={{ margin: 0, fontSize: "0.9375rem", fontWeight: 500, color: "var(--cg-text)", lineHeight: 1.45 }}>
            {textValue(item.label) || textValue(item.metric) || "Evidence record"}
          </p>
          <p style={{ margin: "1px 0 0", fontSize: "0.8125rem", color: "var(--cg-text-2)", lineHeight: 1.45 }}>
            {textValue(item.source) || "Source not supplied"} · {formatPeriod(item.period)}
          </p>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          <span style={{ fontSize: "0.9375rem", fontWeight: 600, color: "var(--cg-text)", overflowWrap: "anywhere", fontVariantNumeric: "tabular-nums" }}>
            {formatEvidenceValue(item)}
          </span>
          <Badge fg={status.fg} bg={status.bg} label={statusLabel} />
          {comparison && <Badge fg={CLASS_BADGE.comparison.fg} bg={CLASS_BADGE.comparison.bg} label={CLASS_BADGE.comparison.label} />}
        </div>
      </button>
      {open && (
        <div style={{ margin: "0 0 12px 26px", display: "flex", flexDirection: "column", gap: 4 }}>
          <p style={detail}>
            <strong style={label}>What it measures.</strong> {textValue(item.definition) || "Not supplied"}
          </p>
          <p style={detail}>
            <strong style={label}>Value.</strong> {formatEvidenceValue(item)}
            {typeof item.currency === "string" && /^[A-Z]{3}$/.test(item.currency) ? ` (${item.currency})` : ""}
          </p>
          <p style={detail}>
            <strong style={label}>Updated.</strong> {item.freshness?.as_of ? formatTimestamp(item.freshness.as_of) : "Not supplied"}
            {stale ? " — stale" : ""}
          </p>
          {freshness && (
            <p style={detail}>
              <strong style={label}>Freshness.</strong> {freshness}
            </p>
          )}
          {coverage && (
            <p style={detail}>
              <strong style={label}>Coverage.</strong> {coverage}
            </p>
          )}
          {limitations.length > 0 ? limitations.map((limitation) => (
            <p key={limitation} style={detail}>
              <strong style={label}>Limitation.</strong> {limitation}
            </p>
          )) : (
            <p style={detail}>
              <strong style={label}>Limitations.</strong> None supplied
            </p>
          )}
          <p style={detail}>
            <strong style={label}>Evidence ID.</strong> <code>{textValue(item.id) || "Not supplied"}</code>
          </p>
          {onOpen && (
            <button
              type="button"
              onClick={onOpen}
              className="rev-cg-icon-btn self-start"
              style={{ marginLeft: -6, color: "var(--cg-text)" }}
            >
              Open in evidence panel
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Phase 5E — the evidence-first workspace renderer for one Rev turn.
 *
 * The same payload contract as RevAnswerView (which the copilot keeps), the
 * same derivations, the same quiet/conversational discipline — restructured
 * into the investigation hierarchy: executive summary first, then the
 * evidence ledger, then the findings hierarchy (findings → calculated
 * changes → hypotheses → unknowns), then next-step guidance. Nothing here
 * strengthens a claim: classifications come from the record's own status and
 * the payload's own validation block, missing values never render as zero,
 * and confidence renders only as the backend's own sentence.
 */
export function RevInvestigationView({
  payload: original, streaming = false, evidenceOpen = false, onOpenEvidence, onFollowUp, dark = false,
}: Props) {
  const payload = useMemo(() => normaliseRevAnswer(original) ?? original, [original]);
  const metricCards = useMemo(() => deriveMetricCards(payload), [payload]);
  const state = useMemo(() => deriveAnswerState(payload, streaming), [payload, streaming]);
  const pill = answerStatePill(state, dark);
  const strong = dark ? "#F2F4F7" : "#101828";
  const muted = dark ? "#98A2B3" : "#667085";
  const border = dark ? "rgba(255,255,255,0.09)" : "#EAECF0";

  const investigation = payload.investigation;
  const steps = recordList<InvestigationStep>(investigation?.steps);
  const currentItems = recordList<EvidenceItem>(payload.evidence?.items);
  const comparisonItems = recordList<EvidenceItem>(payload.evidence?.comparison_items);
  const evidenceItems = [...currentItems, ...comparisonItems];
  const evidenceCount = evidenceItems.length;
  const currencies = [...new Set(evidenceItems.map(item => textValue(item?.currency)).filter(Boolean))];
  const monetary = evidenceItems.some(item => item?.unit === "currency" || Boolean(textValue(item?.currency)));
  const validated = validationSucceeded(payload.evidence);

  const evidenceById = useMemo(() => {
    const map = new Map<string, EvidenceItem>();
    for (const item of evidenceItems) {
      const id = textValue(item?.id);
      if (id && !map.has(id)) map.set(id, item);
    }
    return map;
  }, [payload]);

  const citedEvidenceIds = useMemo(() => {
    const cited = [
      ...recordList<RevFact>(payload.facts),
      ...recordList<RevFact>(payload.comparison_facts),
    ].flatMap(fact => stringList(fact?.evidence_ids));
    return [...new Set(cited)].filter(id => evidenceById.has(id));
  }, [payload, evidenceById]);
  const reliabilityFailures = Array.isArray(payload.reliability?.failures)
    ? payload.reliability.failures.filter(failure => failure && typeof failure.stage === "string")
    : [];
  const warnings = [
    ...stringList(payload.warnings),
    ...stringList(payload.response?.warnings),
    ...(reliabilityFailures.length
      ? [`Some checks did not complete (${reliabilityFailures.map(failure => failure.stage.replace(/_/g, " ")).join(", ")}). Available results are shown without treating the failed checks as successful.`]
      : []),
  ].filter((warning, index, list) => list.indexOf(warning) === index);
  const partialSpecialists = recordList<SpecialistsSummary>(payload.specialists).filter(
    (specialist) => specialist.status !== "success",
  );
  const followUps = stringList(investigation?.follow_ups);
  const body = textValue(payload.text);
  const hasStorefrontScan = Boolean(payload.storefront_review?.scan_v2);
  const pureStorefrontScan = hasStorefrontScan && evidenceCount === 0;
  const evidenceContent = (ev: unknown) => {
    const record = ev as { items?: unknown; limitations?: unknown } | null | undefined;
    return recordList<EvidenceItem>(record?.items).length > 0 ||
      stringList(record?.limitations).length > 0;
  };
  const carriesEvidence = evidenceContent(payload.evidence);
  const mode: RevResponseMode = responseModeOf(payload) ?? (
    recordList(payload.facts).length || recordList(payload.comparison_facts).length ||
    recordList(payload.hypotheses).length || recordList(payload.recommendations).length ||
    Boolean(textValue(payload.response?.situation) || textValue(payload.response?.insight) ||
            textValue(payload.response?.implication) || textValue(payload.response?.recommendation)) ||
    carriesEvidence || hasStorefrontScan
      ? "investigation"
      : "conversational"
  );
  const gate = textValue((payload.understanding as { gate?: unknown } | undefined)?.gate);
  const gateQuiet = gate === "conversational" || gate === "clarify" || gate === "refuse";
  const quiet = gateQuiet || mode === "conversational" || mode === "quick_verification";
  let shown = body;
  const appendSection = (label: string, text: string): { id?: string; label: string; text: string } | null => {
    if (!text || coveredBy(shown, text)) return null;
    shown += `\n${text}`;
    return { label, text };
  };
  const adaptiveSections = answerSections(payload.response);
  const sections = adaptiveSections.length > 0
    ? adaptiveSections.flatMap(section => {
        const added = appendSection(section.label, section.text);
        return added ? [{ ...added, id: section.id }] : [];
      })
    : (["situation", "insight", "implication", "recommendation"] as const).flatMap(key => {
        const added = appendSection(key[0].toUpperCase() + key.slice(1), textValue(payload.response?.[key]));
        return added ? [added] : [];
      });
  const confidence = answerConfidence(payload.response);
  const confidenceSentence = confidence && !coveredBy(shown, confidence.communication)
    ? confidence.communication
    : null;
  const coverageDisclosureData = confidence?.coverage
    ? coverageDisclosure(confidence.coverage)
    : null;
  const factEntry = (fact: RevFact) => ({
    text: textValue(fact.text),
    ids: stringList(fact?.evidence_ids).filter(id => evidenceById.has(id)),
  });
  const facts = recordList<RevFact>(payload.facts).map(factEntry)
    .filter(entry => entry.text && !coveredBy(shown, entry.text));
  const comparisonFacts = recordList<RevFact>(payload.comparison_facts).map(factEntry)
    .filter(entry => entry.text && !coveredBy(shown, entry.text)
      && !facts.some(other => other.text === entry.text));
  const hypotheses = recordList<RevHypothesis>(payload.hypotheses).map(item => textValue(item.statement)).filter(text => text && !coveredBy(shown, text));
  const unknowns = stringList(payload.unknowns).filter(text => !coveredBy(shown, text));
  const recommendations = recordList<RevRecommendation>(payload.recommendations).filter(item => {
    const parts = [item.label, item.why, item.measure].map(textValue).filter(Boolean);
    return parts.length > 0 && !parts.every(text => coveredBy(shown, text));
  });
  const hasEvidence = Boolean(evidenceContent(payload.evidence) || facts.length || hypotheses.length || unknowns.length || recommendations.length || recordList(payload.comparison_facts).length || recordList(payload.facts).length);
  const hasSummary = Boolean(body || sections.length || confidenceSentence);
  const hasFindings = facts.length > 0 || comparisonFacts.length > 0 || hypotheses.length > 0 || unknowns.length > 0;
  const hasNextSteps = recommendations.length > 0 || (followUps.length > 0 && !streaming);
  const empty = !hasSummary && !hasStorefrontScan && !facts.length && !comparisonFacts.length && !hypotheses.length && !unknowns.length && !recommendations.length;

  const ledgerShown = !quiet && evidenceItems.length > 0;
  const showProvenance = quiet ? monetary : Boolean((investigation?.period?.start && !pureStorefrontScan) || monetary);
  const showSources = citedEvidenceIds.length > 0 && (!quiet || monetary);
  const showHowChecked = !quiet && (steps.length > 0 || evidenceItems.length > 0);
  const showEvidenceButton = (!quiet || monetary) && !pureStorefrontScan && !(ledgerShown && onOpenEvidence);

  const renderCitedEntry = (entry: { text: string; ids: string[] }) => (
    <>
      {entry.text}
      {entry.ids.map(id => {
        const item = evidenceById.get(id);
        if (!item) return null;
        return (
          <CitationChip
            key={id}
            number={citedEvidenceIds.indexOf(id) + 1}
            item={item}
            tone={dark ? "dark" : "light"}
            variant="marker"
            onOpen={onOpenEvidence}
          />
        );
      })}
    </>
  );

  const tone = dark ? "dark" : "light";
  const list: CSSProperties = { margin: "0.25em 0 0" };
  const subLabel = (text: string, badge?: { fg: string; bg: string; label: string }) => (
    <div className="flex flex-wrap items-center gap-2" style={{ margin: "0.75em 0 0" }}>
      <h4 style={{ margin: 0, fontSize: "0.9375rem", lineHeight: 1.5, fontWeight: 600 }}>{text}</h4>
      {badge && <Badge fg={badge.fg} bg={badge.bg} label={badge.label} />}
    </div>
  );

  return (
    <article className="rev-md flex min-w-0 flex-col gap-5" data-tone={tone} data-rev-answer="">
      {!quiet && state !== "streaming" && state !== "verified" && !pureStorefrontScan && (
        <div className="flex flex-wrap items-center gap-2">
          <span style={{
            fontSize: "0.75rem", lineHeight: "1.125rem", fontWeight: 500,
            color: pill.fg, background: pill.bg, padding: "1px 8px", borderRadius: 9999,
          }}>
            {pill.label}
          </span>
          {investigation?.label && (
            <span style={{ fontSize: "0.8125rem", color: "var(--cg-text-2)" }}>{textValue(investigation.label)}</span>
          )}
        </div>
      )}

      {streaming && !quiet && steps.length > 0 && (
        <InvestigationTimeline
          steps={steps}
          investigation={investigation}
          streaming={streaming}
          dark={dark}
          compact
        />
      )}

      {!quiet && !streaming && body && <RevVerifiedComparison text={body} dark={dark} strong={strong} muted={muted} border={border} />}

      {/* Executive summary — the answer first, unboxed, in ChatGPT prose. The
          backend's own ordered sections follow as h4-scale labels, then its
          confidence sentence. Never a badge, never a percentage, never filler. */}
      {!quiet && hasSummary && (
        <section aria-label="Executive summary">
          <h3 className="sr-only">Summary</h3>
          {body && <RevMarkdown text={body} tone={tone} streaming={streaming} />}
          {sections.map(section => <section key={section.id ?? section.label} style={{ marginTop: "1.25em" }}>
            <h4 style={{ margin: "0 0 0.25em", fontSize: "1em", lineHeight: 1.5, fontWeight: 600 }}>{section.label}</h4>
            <RevMarkdown text={section.text} tone={tone} streaming={streaming} />
          </section>)}
          {confidenceSentence && (
            <p style={{ margin: "1em 0 0" }}>{confidenceSentence}</p>
          )}
        </section>
      )}

      {quiet && body && (
        <RevMarkdown text={body} tone={tone} streaming={streaming} />
      )}

      {empty && <p style={{ margin: 0 }}>No answer content was returned.</p>}

      {/* KPI cards built only from retrieved evidence records, shown when
          they add more than the prose. The verified-comparison card set takes
          precedence. */}
      {!quiet && !streaming && metricCards.length > 0 && !parseVerifiedComparison(body) && (
        <RevMetricCards cards={metricCards} tone={tone} onOpen={onOpenEvidence ? () => onOpenEvidence() : undefined} />
      )}

      {!quiet && !streaming && hasStorefrontScan && (
        <RevStorefrontScanCard
          storefrontReview={payload.storefront_review}
          dark={dark}
          onFollowUp={onFollowUp}
        />
      )}

      {/* Evidence ledger — every retrieved record with its own
          classification, as a quiet hairline list. */}
      {!quiet && !streaming && evidenceItems.length > 0 && (
        <section aria-label="Evidence">
          <SectionHeading title="Evidence" count={evidenceCount}
            action={onOpenEvidence ? (
              <button
                type="button"
                onClick={() => onOpenEvidence()}
                aria-expanded={evidenceOpen}
                aria-label="Open evidence panel"
                className="rev-cg-icon-btn"
              >
                View all
                <ArrowUpRight size={14} strokeWidth={1.8} aria-hidden="true" />
              </button>
            ) : undefined} />
          <div style={{ borderTop: "1px solid var(--cg-border)", marginTop: 4 }}>
            {currentItems.map((item, index) => (
              <EvidenceLedgerRow key={textValue(item?.id) || `current-${index}`} item={item} comparison={false}
                validated={validated}
                onOpen={onOpenEvidence ? () => onOpenEvidence() : undefined} />
            ))}
            {comparisonItems.map((item, index) => (
              <EvidenceLedgerRow key={textValue(item?.id) || `comparison-${index}`} item={item} comparison
                validated={validated}
                onOpen={onOpenEvidence ? () => onOpenEvidence() : undefined} />
            ))}
          </div>
        </section>
      )}

      {/* Findings hierarchy — backend findings with claim-adjacent citations,
          then backend-derived calculations, then hypotheses (never verified),
          then unknowns. */}
      {!quiet && hasFindings && (
        <section aria-label="Findings">
          <SectionHeading title="Findings" />
          {facts.length > 0 && (
            <div>
              {(comparisonFacts.length > 0 || hypotheses.length > 0 || unknowns.length > 0) && subLabel("Verified in your store data")}
              <ul style={list}>
                {[...new Map(facts.map(entry => [entry.text, entry])).values()].map(entry => (
                  <li key={entry.text}>{renderCitedEntry(entry)}</li>
                ))}
              </ul>
            </div>
          )}
          {comparisonFacts.length > 0 && (
            <div>
              {subLabel("Compared with the previous period", CLASS_BADGE.calculated)}
              <ul style={list}>
                {[...new Map(comparisonFacts.map(entry => [entry.text, entry])).values()].map(entry => (
                  <li key={entry.text}>{renderCitedEntry(entry)}</li>
                ))}
              </ul>
            </div>
          )}
          {hypotheses.length > 0 && (
            <div>
              {subLabel("Hypotheses — not verified", CLASS_BADGE.hypothesis)}
              <ul style={list}>
                {[...new Set(hypotheses)].map(text => (
                  <li key={text}><FlaskConical size={13} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6, color: "var(--cg-text-3)" }} aria-hidden="true" />{text}</li>
                ))}
              </ul>
            </div>
          )}
          {unknowns.length > 0 && (
            <div>
              {subLabel("Unknowns and limits", CLASS_BADGE.unknown)}
              <ul style={list}>
                {[...new Set(unknowns)].map(text => (
                  <li key={text}><HelpCircle size={13} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6, color: "var(--cg-text-3)" }} aria-hidden="true" />{text}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* Next-step guidance — investigation only. Recommendations render as
          a numbered list (a sequence the merchant works through); follow-ups
          send a new question. Nothing here executes a store change. */}
      {!quiet && hasNextSteps && (
        <section aria-label="Next steps">
          <SectionHeading title="Next steps" />
          {recommendations.length > 0 && <p style={{ margin: "0 0 0.25em", fontSize: "0.875rem", color: "var(--cg-text-2)" }}>Recommendations only. Nothing was changed or sent.</p>}
          {recommendations.length > 0 && (
            <ol style={list}>
              {recommendations.map((recommendation, index) => (
                <li key={index}>
                  <strong>{textValue(recommendation.label)}</strong>
                  {(textValue(recommendation.why) || textValue(recommendation.measure)) && (
                    <span style={{ display: "block" }}>
                      {textValue(recommendation.why)}
                      {textValue(recommendation.measure) ? ` Measure: ${recommendation.measure}` : ""}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          )}
          {followUps.length > 0 && !streaming && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Continue investigating" style={{ marginTop: 12 }}>
              {followUps.slice(0, 4).map((followUp) => (
                <button
                  key={followUp}
                  type="button"
                  onClick={() => onFollowUp?.(followUp)}
                  disabled={!onFollowUp}
                  className="rev-cg-pill"
                >
                  <CornerDownRight size={14} strokeWidth={1.8} aria-hidden="true" style={{ flexShrink: 0, color: "var(--cg-text-3)" }} />
                  {followUp}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {!quiet && partialSpecialists.length > 0 && (
        <div style={{
          display: "flex", gap: 10, alignItems: "flex-start",
          background: "rgba(224,138,0,0.08)", borderRadius: 12, padding: "10px 12px",
        }} role="status">
          <TriangleAlert size={16} color="#b45309" style={{ marginTop: 3, flexShrink: 0 }} aria-hidden="true" />
          <div>
            <p style={{ margin: 0, fontSize: "0.875rem", fontWeight: 600 }}>
              Some checks could not complete
            </p>
            <p style={{ margin: "2px 0 0", fontSize: "0.875rem", color: "var(--cg-text-2)", lineHeight: 1.55 }}>
              {partialSpecialists.map((specialist) => `${textValue(specialist.name) || "Check"} (${textValue(specialist.status) || "unknown"})`).join(", ")}.
              Available findings are still shown; nothing was estimated to fill the gap.
            </p>
          </div>
        </div>
      )}

      {warnings.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: "1.25em" }} aria-label="Warnings">
          {warnings.map((warning) => (
            <li key={warning} style={{ fontSize: "0.8125rem", color: "var(--cg-text-2)", lineHeight: 1.55, margin: "2px 0", minHeight: 0 }}>{warning}</li>
          ))}
        </ul>
      )}

      {/* Answer footer: provenance, cited sources, method and (only when the
          ledger above is not shown) the evidence drawer, in one quiet block
          (ChatGPT's source row sits at the end of the answer, above actions). */}
      {!streaming && (showProvenance || showSources || showHowChecked || showEvidenceButton) && (
        <footer className="flex flex-col gap-1.5" aria-label="About this answer">
          {(showProvenance || showSources) && (
            <div className="flex flex-col gap-1.5">
              {showProvenance && (
                <p style={{ margin: 0, fontSize: "0.8125rem", lineHeight: 1.5, color: "var(--cg-text-3)" }}>
                  Based on recorded store data
                  {investigation?.period?.start ? ` for ${formatPeriod(investigation.period)}` : ""}
                  {monetary && currencies.length > 0 ? ` · ${currencies.join(", ")}` : ""}.
                </p>
              )}
              {showSources && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1" aria-label="Evidence cited in this answer">
                  <span style={{ fontSize: "0.8125rem", color: "var(--cg-text-2)", fontWeight: 500 }}>Sources:</span>
                  {citedEvidenceIds.map((id) => {
                    const item = evidenceById.get(id);
                    if (!item) return null;
                    return (
                      <CitationChip
                        key={id}
                        number={citedEvidenceIds.indexOf(id) + 1}
                        item={item}
                        tone={tone}
                        variant="source"
                        onOpen={onOpenEvidence}
                      />
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {(showHowChecked || showEvidenceButton) && (
            <div className="flex flex-wrap items-start gap-x-2" style={{ marginLeft: -6 }}>
              {showEvidenceButton && (
                <button
                  type="button"
                  onClick={() => onOpenEvidence?.()}
                  disabled={!hasEvidence || !onOpenEvidence}
                  aria-expanded={evidenceOpen}
                  className="rev-cg-icon-btn"
                  style={evidenceOpen ? { color: "var(--cg-text)", background: "var(--cg-a05)" } : undefined}
                >
                  <Database size={14} aria-hidden="true" />
                  {evidenceCount ? `Evidence (${evidenceCount})` : hasEvidence ? "Evidence and limitations" : "No evidence records"}
                </button>
              )}
              {showHowChecked && (
                <details className="group min-w-0 [&[open]]:basis-full">
                  <summary className="rev-cg-icon-btn" style={{ listStyle: "none", display: "inline-flex" }}>
                    <ChevronRight size={14} className="transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
                    How I checked
                  </summary>
                  <div style={{ padding: "4px 0 6px 26px", display: "flex", flexDirection: "column", gap: 10, color: "var(--cg-text-2)" }}>
                    {steps.length > 0 && (
                      <div>
                        <p style={{ ...DISCLOSURE_HEADING, color: "var(--cg-text)" }}>Checks that ran</p>
                        <ul style={{ margin: 0, paddingLeft: "1.25em" }}>
                          {steps.map((step, index) => (
                            <li key={textValue(step?.id) || index} style={{ ...DISCLOSURE_LINE, margin: "2px 0", minHeight: 0 }}>
                              {textValue(step?.label) || textValue(step?.tool) || "Unnamed check"} — {stepStatusWord(step?.status)}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div>
                      <p style={{ ...DISCLOSURE_HEADING, color: "var(--cg-text)" }}>Period and currency</p>
                      <p style={DISCLOSURE_LINE}>
                        {investigation?.period?.start ? formatPeriod(investigation.period) : "Period unavailable"}
                        {" · "}
                        {currencies.length > 0 ? currencies.join(", ") : "Currency unavailable"}
                      </p>
                      {investigation?.period?.compared_to?.start && (
                        <p style={{ ...DISCLOSURE_LINE, marginTop: 2 }}>
                          Compared with {formatPeriod(investigation.period.compared_to)}
                          {textValue(investigation.period.compared_to.label) ? ` — ${investigation.period.compared_to.label}` : ""}
                        </p>
                      )}
                    </div>
                    {coverageDisclosureData && (
                      <div>
                        <p style={{ ...DISCLOSURE_HEADING, color: "var(--cg-text)" }}>Coverage and data state</p>
                        <p style={DISCLOSURE_LINE}>{coverageDisclosureData.summary}</p>
                        {coverageDisclosureData.limits.map(limit => (
                          <p key={limit} style={{ ...DISCLOSURE_LINE, marginTop: 2 }}>{limit}</p>
                        ))}
                      </div>
                    )}
                  </div>
                </details>
              )}
            </div>
          )}
        </footer>
      )}
    </article>
  );
}

export default RevInvestigationView;

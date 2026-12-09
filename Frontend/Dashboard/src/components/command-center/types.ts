import type { BusinessHealthContract, OperationalActivityContract } from "@/lib/businessHealth";
import type { IntegrationState } from "@/lib/integrationState";

export type Availability = "available" | "stale" | "partial" | "unknown" | "not_synchronized" | "unauthorized" | "unsupported" | "retrieval_failed";
export type BusinessMetric = {
  id: string; label: string; value: number | null; unit: "money" | "count" | "percent";
  currency: string | null; definition: string; availability: Availability;
  availability_reason: string | null; reporting_period: { timezone: string };
  zero_semantics: "verified_zero" | "unverified_zero_withheld" | null;
};
export type SignalEvaluationState =
  | "verified"
  | "not_detected"
  | "not_evaluated"
  | "evaluation_failed"
  | "stale";

export type SignalCategoryId =
  | "storefront_readiness"
  | "traffic_acquisition"
  | "sales_revenue"
  | "conversion_purchasing"
  | "product_inventory"
  | "customer_fulfillment";

export type SignalEvaluationItem = {
  id: SignalCategoryId;
  label: string;
  category: SignalCategoryId;
  state: SignalEvaluationState;
  finding_types: string[];
  source: string;
  last_evaluated_at: string | null;
  reason: string;
};

export type SignalEvaluationCoverage = {
  contract_version: "signal-evaluation-coverage-v1";
  evaluated_at: string;
  period_days: number;
  complete: boolean;
  incomplete: boolean;
  summary: {
    total_signals: number;
    evaluated_count: number;
    verified_findings_count: number;
    not_detected_count: number;
    not_evaluated_count: number;
    failed_count: number;
    stale_count: number;
  };
  signals: SignalEvaluationItem[];
};

/**
 * A finding, as the Command Center receives it.
 *
 * The fields marked optional below genuinely can be absent on the wire, and
 * they used to be declared as required. That mattered: `tsc` therefore had no
 * reason to object to `finding.confidence.classification.replaceAll(...)`, and
 * three separate production crashes on `/dashboard/overview` traced back to a
 * required-looking field that was not there. A declared type is not a guarantee
 * about the wire — when the two disagree, believe the wire.
 *
 * Everything optional here is rendered through a guard. If you add a field the
 * backend may omit, mark it optional; the compiler will then find every unsafe
 * read for you, which is the entire point.
 */
export type Finding = {
  contract_version: "command-center-priority-finding-v1";
  id: string; organization_id: string; store_id: string; type: string;
  /** Optional: some producers record only `signal_category`. */
  category?: string | null;
  signal_category?: SignalCategoryId;
  evaluation_state?: SignalEvaluationState;
  severity: "critical" | "high" | "medium" | "low";
  title: string; description: string;
  priority: { method_version: "finding-priority-v1"; classification: string; rationale: string[];
    tie: { finding_ids: string[]; statement: string } | null };
  /** `kind`/`timezone` are optional: a finding written before either existed has neither. */
  reporting_period?: { kind?: string; timezone?: string; start: string | null; end: string | null;
    current_start?: string | null; current_end?: string | null; comparison_start?: string | null; comparison_end?: string | null } | null;
  detected_at: string; last_verified_at: string | null;
  evidence_freshness: { state: string; as_of: string | null; observed_at: string | null; age_seconds: number | null; reason: string | null };
  coverage: { state: string; complete: boolean; source: string | null; run_id: string | null };
  /** `classification` and `rationale` are both optional in practice. */
  confidence?: { classification?: "high" | "moderate" | "low" | "insufficient_evidence" | "unable_to_determine";
    rationale?: string[]; numerical_score: null } | null;
  limitations: string[]; unknowns: string[];
  lifecycle?: { state: string; current_validity: string; invalidated: boolean } | null;
  evidence?: { classification?: string; source?: string;
    observations?: { label: string; value: number | string | null; unit: string; currency: string | null;
      /** Optional: `count(...)` and `money(...)` omit it for most finding types. */
      period?: string; availability: string }[];
    references?: { id: string; source_type: string; source_record_id: string }[]; duplicate_finding_ids?: string[] } | null;
  recommendation: { available: boolean; step: string | null; rationale: string | null; expected_result: string | null;
    validation_method: string | null; prerequisites: string[]; lifecycle_state?: string; read_only: true; executed: false };
  investigation: { finding_id: string; route: string; context_contract: "rev-selected-finding-v1"; revalidate_on_open: true };
  read_only: true;
  margin_impact?: FindingMarginImpact | null;
  next_step: { label: string; route: string };
};
export type EvidenceResource = {
  store_id: string; resource: string; label: string; availability: Availability;
  reason: string | null; freshness: string; last_success_at: string | null;
  last_attempt_at: string | null; sync_state: string; limitations: string[]; coverage: string;
};
export type StoreSummary = {
  id: string;
  name: string;
  display_name?: string | null;
  shop_domain?: string | null;
  platform: string;
  iana_timezone?: string | null;
  connection_status?: string | null;
};

export type FindingMarginImpact = {
  status: "verified" | "partial_cogs" | "awaiting_cogs" | "currency_mismatch";
  source: string;
  truth_status: string;
  currency: string;
  gross_sales_low: number;
  gross_sales_likely: number;
  gross_sales_high: number;
  margin_low: number | null;
  margin_likely: number | null;
  margin_high: number | null;
  headline_amount: number | null;
  contribution_margin_low: number | null;
  gross_margin_pct: number | null;
  contribution_margin_pct: number | null;
  cogs_coverage_pct: number;
  note: string;
};

export type MarginAtRiskSummary = {
  status: string;
  truth_status: string;
  gross_margin_pct: number | null;
  contribution_margin_pct: number | null;
  cogs_coverage_pct: number;
  currencies: Array<{
    currency: string;
    gross_low: number;
    gross_likely: number;
    gross_high: number;
    margin_low: number;
    margin_likely: number;
    margin_high: number;
    contribution_margin_low: number | null;
  }>;
  note: string;
};

export type BriefingAssessmentState =
  | "normal"
  | "attention_needed"
  | "important_development"
  | "investigating"
  | "insufficient_evidence"
  | "unavailable";

export type BriefingDataQualityState =
  | "verified"
  | "partial"
  | "stale"
  | "syncing"
  | "insufficient"
  | "unavailable";

export type FeaturedIntelligenceEmptyState =
  | "no_new_findings"
  | "insufficient_evidence"
  | "investigation_running"
  | "generation_failed"
  | "no_previous_briefing";

export type FeaturedIntelligenceItem = {
  id: string;
  finding_id: string;
  title: string;
  explanation: string;
  why_it_matters: string | null;
  evidence_summary: string;
  verification_status: "verified" | "hypothesis";
  confidence: string;
  severity: "critical" | "high" | "medium" | "low";
  category: string;
  detected_at: string;
  last_verified_at: string | null;
  is_new: boolean;
  action_label: string;
  action_route: string;
  references: { id: string; source_type: string; source_record_id: string }[];
};

export type FeaturedIntelligenceContract = {
  status: "qualified" | "empty";
  empty_state: FeaturedIntelligenceEmptyState | null;
  item: FeaturedIntelligenceItem | null;
};

export type RecentDevelopmentLifecycle = "new" | "ongoing" | "resolved";

export type RecentDevelopmentItem = {
  id: string;
  category: string;
  lifecycle: RecentDevelopmentLifecycle;
  title: string;
  explanation: string;
  occurred_at: string;
  finding_id: string | null;
  route: string | null;
  action_label: string | null;
};

export type RecentDevelopmentsContract = {
  empty_state: "no_changes" | "no_previous_briefing" | null;
  items: RecentDevelopmentItem[];
};

export type VerifiedLedgerMeasuredChip = {
  label: string;
  value: string;
  tone: "positive" | "neutral" | "attention";
};

export type VerifiedLedgerTimelineEntry = {
  id: string;
  kind: "action_executed" | "action_rolled_back" | "finding_cleared" | "recovery_order_matched";
  action_id: string | null;
  action_type: string;
  title: string;
  status: string;
  occurred_at: string | null;
  rollback_available: boolean;
  confirmation_hash: string | null;
  before_after: {
    before_label: string;
    after_label: string;
    measurement_note: string;
  };
  measured_reality: VerifiedLedgerMeasuredChip[];
};

export type VerifiedValueLedger = {
  summary: {
    total_actions: number;
    executed_count: number;
    rolled_back_count: number;
    awaiting_confirmation_count: number;
    cleared_findings_count: number;
    resolved_findings_count: number;
    verified_cleared_after_action_count: number;
    token_matched_recovered_orders_count: number;
    token_matched_recovered_revenue: number | null;
    currency: string | null;
    post_fix_redirect_telemetry: {
      before_broken_sessions: number;
      after_broken_sessions: number;
      after_target_sessions: number;
    } | null;
    attribution_method: string;
  };
  timeline: VerifiedLedgerTimelineEntry[];
  executed: number;
  rolled_back: number;
  cleared_findings: number;
};

export type FirstLeakReceipt = {
  version: string;
  store_id: string;
  shop_domain: string | null;
  shop_name: string | null;
  primary_domain_host: string | null;
  phase: "fast_pass_ready" | "backfilling" | "complete";
  generated_at: string;
  fast_pass_duration_ms: number | null;
  backfill_pending_domains: string[];
  pixel_status: string;
  currency: string | null;
  mixed_currency: boolean;
  window_60d: {
    orders_count: number;
    net_sales: number | null;
    discounts_given: number | null;
    abandoned_carts_count: number;
    abandoned_carts_value: number | null;
    unit_cost_skus_synced: number;
    unit_cost_items_synced: number;
  };
  net_profit_headline: {
    truth_status: string;
    net_revenue: number;
    cogs_coverage_pct: number;
    contribution_margin_before_ads: number | null;
    true_net_profit: number | null;
    net_margin_pct: number | null;
    losing_money_skus_count: number;
  } | null;
  top_leaks: Array<{
    id: string;
    type: string;
    title: string;
    severity: string;
    summary: string | null;
    impact_amount: number | null;
    currency: string | null;
    action_url: string;
  }>;
  open_findings_count: number;
};

export type NetProfitSummaryChip = {
  period_days: number;
  currency: string | null;
  truth_status: string;
  net_revenue?: number;
  cogs_coverage_pct?: number;
  contribution_margin_before_ads?: number | null;
  true_net_profit?: number | null;
  net_margin_pct?: number | null;
  losing_money_skus_count?: number;
};

export type CommandCenterData = {
  contract_version: "command-center-v1"; read_only: true; retrieved_at: string;
  context: {
    organization_id: string;
    store: StoreSummary | null;
    stores?: StoreSummary[];
    currency: string | null;
    reporting_period: {
      kind: string;
      label?: string;
      days?: number;
      timezone: string;
      timezone_verified?: boolean;
      start?: string | null;
      end?: string | null;
      note: string;
    };
    comparison_period: {
      kind: string;
      label?: string;
      timezone?: string;
      start?: string | null;
      end?: string | null;
      comparability: string;
    };
  };
  business_state: {
    id: string | null; version: string | null; generated_at: string | null;
    data_freshness_at: string | null; computation_status: string;
    presentation_status: "current" | "stale" | "partial" | "failed" | "unavailable" | "unknown";
    stale: boolean; warnings: string[];
  };
  integration: IntegrationState | null;
  margin_at_risk?: MarginAtRiskSummary | null;
  verified_value_ledger?: VerifiedValueLedger | null;
  first_leak_receipt?: FirstLeakReceipt | null;
  net_profit_summary?: NetProfitSummaryChip | null;
  briefing: {
    headline: string; summary: string; tone: "default" | "attention" | "neutral";
    observation: string | null; implication: string | null; evidence_quality: string;
    no_findings_note: string | null; limitations: string[];
    next_investigation: { kind: string; finding_id: string | null; label: string; reason: string; route: string };
    generated_at?: string | null;
    previous_generated_at?: string | null;
    has_previous_briefing?: boolean;
    assessment?: {
      state: BriefingAssessmentState;
      label: string;
      data_quality: BriefingDataQualityState;
      data_quality_label: string;
    };
    featured_intelligence?: FeaturedIntelligenceContract;
    recent_developments?: RecentDevelopmentsContract;
    generated_from?: {
      business_state_id: string | null;
      finding_id: string | null;
      integration_evaluated_at: string | null;
    };
  };
  metrics: BusinessMetric[]; findings: Finding[];
  priority_finding: Finding | null;
  priority_selection: { method_version: "finding-priority-v1"; eligible_count: number;
    tie: Finding["priority"]["tie"]; exclusions: { finding_id: string; title: string; reason: string }[];
    no_defensible_priority: boolean; reason: string | null };
  signal_evaluation?: SignalEvaluationCoverage | null;
  business_health?: BusinessHealthContract | null;
  operational_activity?: OperationalActivityContract | null;
  activity: { id: string; kind: "system" | "business"; type: string; label: string; occurred_at: string; note: string; finding_id?: string }[];
  evidence: {
    overall: string; snapshot_generated_at: string | null; source_data_at: string | null;
    last_successful_sync_at: string | null; resources: EvidenceResource[];
    limitations: string[]; unknown_semantics: string;
  };
};
export type CommandCenterResponse = { success: true; data: CommandCenterData };

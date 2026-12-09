import { api, ApiError, getApiBaseUrl, getStreamingAuthHeaders } from "@/lib/api";

export interface PayoutReportProfile {
  legal_name: string;
  org_number: string | null;
  vat_number: string | null;
  address_lines: string[];
  country: string | null;
  report_language: "en" | "sv";
  fiscal_year_end_month: number;
  report_prefix: string | null;
  auto_email: boolean;
  recipients: string[];
}

export interface PayoutReportTotals {
  currency: string;
  count: number;
  charges: string;
  refunds: string;
  other: string;
  fees: string;
  net: string;
}

export interface PayoutReportSummary {
  id: string;
  period: string;
  version: number;
  status: "ready" | "superseded";
  report_number: string;
  payout_count: number;
  totals: PayoutReportTotals[];
  fingerprint: string;
  generated_at: string;
  emailed_at: string | null;
  emailed_to: string[] | null;
}

export interface PayoutReportProblem {
  code: string;
  message: string;
  payout_id?: string;
}

export type PayoutRunStatus = "ready" | "unchanged" | "pending" | "blocked" | "failed";

export interface PayoutReportMonth {
  period: string;
  report: PayoutReportSummary | null;
  versions: { id: string; version: number; status: string; report_number: string; generated_at: string }[];
  last_run: { period: string; status: PayoutRunStatus; problems: PayoutReportProblem[]; trigger: string; created_at: string } | null;
}

export interface GenerateResult {
  status: PayoutRunStatus;
  problems: PayoutReportProblem[];
  report: PayoutReportSummary | null;
}

export const EMPTY_PROFILE: PayoutReportProfile = {
  legal_name: "",
  org_number: null,
  vat_number: null,
  address_lines: [],
  country: null,
  report_language: "en",
  fiscal_year_end_month: 12,
  report_prefix: null,
  auto_email: false,
  recipients: [],
};

const base = (storeId: string) => `/payout-reports/stores/${encodeURIComponent(storeId)}`;

export async function getPayoutProfile(storeId: string): Promise<{ profile: PayoutReportProfile | null; can_manage: boolean }> {
  const response = await api.get<{ success: boolean; data: { profile: PayoutReportProfile | null; can_manage: boolean } }>(`${base(storeId)}/profile`);
  if (response.data?.success !== true) throw new Error("Could not load the company details.");
  return response.data.data;
}

export async function savePayoutProfile(storeId: string, profile: PayoutReportProfile): Promise<PayoutReportProfile> {
  const response = await api.put<{ success: boolean; data: { profile: PayoutReportProfile } }>(`${base(storeId)}/profile`, profile);
  if (response.data?.success !== true) throw new Error("Could not save the company details.");
  return response.data.data.profile;
}

export async function listPayoutReports(storeId: string): Promise<{ profile_complete: boolean; months: PayoutReportMonth[] }> {
  const response = await api.get<{ success: boolean; data: { profile_complete: boolean; months: PayoutReportMonth[] } }>(`${base(storeId)}/reports`);
  if (response.data?.success !== true || !Array.isArray(response.data.data?.months)) throw new Error("Could not load the payout reports.");
  return response.data.data;
}

export async function generatePayoutReport(storeId: string, period: string): Promise<GenerateResult> {
  const response = await api.post<{ success: boolean; data: GenerateResult }>(`${base(storeId)}/reports/${encodeURIComponent(period)}/generate`, {}, { timeoutMs: 180000 });
  if (response.data?.success !== true) throw new Error("The report could not be prepared.");
  return response.data.data;
}

export async function emailPayoutReport(storeId: string, reportId: string): Promise<string[]> {
  const response = await api.post<{ success: boolean; data: { emailed_to: string[] } }>(`${base(storeId)}/reports/${encodeURIComponent(reportId)}/email`, {});
  if (response.data?.success !== true) throw new Error("The report could not be e-mailed.");
  return response.data.data.emailed_to;
}

export type PayoutReportFormat = "pdf" | "docx" | "xlsx";

export const PAYOUT_REPORT_FORMATS: ReadonlyArray<{ format: PayoutReportFormat; label: string; description: string }> = [
  { format: "pdf", label: "PDF", description: "For filing and sharing" },
  { format: "docx", label: "Word (.docx)", description: "Editable document" },
  { format: "xlsx", label: "Excel (.xlsx)", description: "Figures as numbers, one sheet per section" },
];

function formatName(format: PayoutReportFormat): string {
  return PAYOUT_REPORT_FORMATS.find((f) => f.format === format)?.label.replace(/ \(.*\)$/, "") ?? "file";
}

/** File name from Content-Disposition (RFC 5987 filename* first). */
export function dispositionFileName(disposition: string | null): string | null {
  if (!disposition) return null;
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (extended) {
    try { return decodeURIComponent(extended[1].trim()); } catch { /* fall through */ }
  }
  return /filename="([^"]+)"/i.exec(disposition)?.[1] ?? null;
}

/** Download an issued report as PDF, Word or Excel. All three carry the same figures. */
export async function downloadPayoutReport(storeId: string, report: PayoutReportSummary, format: PayoutReportFormat = "pdf"): Promise<void> {
  const headers = await getStreamingAuthHeaders();
  const response = await fetch(`${getApiBaseUrl()}${base(storeId)}/reports/${encodeURIComponent(report.id)}/${format}`, {
    headers,
    credentials: "include",
  });
  if (!response.ok) throw new ApiError(response.status, `The ${formatName(format)} file could not be downloaded.`);
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = dispositionFileName(response.headers.get("Content-Disposition")) || `${report.report_number}.${format}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function monthLabel(period: string): string {
  const [year, month] = period.split("-").map(Number);
  return `${MONTHS[month - 1]} ${year}`;
}

/** Exact display of a decimal string (no float conversion). */
export function formatDecimal(value: string): string {
  const negative = value.startsWith("-");
  const [whole, fraction] = value.replace("-", "").split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${grouped}${fraction ? `.${fraction}` : ""}`;
}

export function netSummary(report: PayoutReportSummary): string {
  if (report.totals.length === 0) return "No payouts";
  return report.totals.map((t) => `${formatDecimal(t.net)} ${t.currency}`).join(" + ");
}

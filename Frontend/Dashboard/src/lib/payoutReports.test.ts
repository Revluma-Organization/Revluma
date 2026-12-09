import { describe, expect, it } from "vitest";
import { PAYOUT_REPORT_FORMATS, dispositionFileName, formatDecimal, monthLabel, netSummary, type PayoutReportSummary } from "./payoutReports";
import { MVP_NAV } from "@/data/nav";

const report = (totals: PayoutReportSummary["totals"]): PayoutReportSummary => ({
  id: "r1", period: "2026-11", version: 1, status: "ready", report_number: "MS-2026-11", payout_count: 4,
  totals, fingerprint: "f", generated_at: "2026-12-02T06:00:00Z", emailed_at: null, emailed_to: null,
});

describe("payout report helpers", () => {
  it("formats exact decimal strings without float conversion", () => {
    expect(formatDecimal("194149.65")).toBe("194,149.65");
    expect(formatDecimal("-2265.00")).toBe("-2,265.00");
    expect(formatDecimal("9007199254740993.01")).toBe("9,007,199,254,740,993.01");
    expect(formatDecimal("1500")).toBe("1,500");
  });

  it("labels months and net totals per currency", () => {
    expect(monthLabel("2026-11")).toBe("November 2026");
    expect(netSummary(report([]))).toBe("No payouts");
    expect(netSummary(report([
      { currency: "SEK", count: 4, charges: "201113.40", refunds: "-2265.00", other: "0.00", fees: "-4698.75", net: "194149.65" },
    ]))).toBe("194,149.65 SEK");
  });

  it("stays out of the workspace navigation until the payout scopes are approved", () => {
    // Backend/src/utils/shopify.js strips read_shopify_payments_* in
    // UNUSED_REMOVED_SCOPES, so a merchant connecting today can never grant the
    // access the report needs. The route and API stay mounted for stores that
    // already granted it; the rail must not advertise a dead promise.
    expect(MVP_NAV.some((item) => item.to === "/dashboard/payout-reports")).toBe(false);
  });

  it("offers PDF, Word and Excel downloads with the server's file name", () => {
    expect(PAYOUT_REPORT_FORMATS.map((f) => f.format)).toEqual(["pdf", "docx", "xlsx"]);
    expect(dispositionFileName(`attachment; filename="Payout-report_matsilver-se_MS-2026-11.xlsx"; filename*=UTF-8''Payout-report_matsilver-se_MS-2026-11.xlsx`))
      .toBe("Payout-report_matsilver-se_MS-2026-11.xlsx");
    expect(dispositionFileName('attachment; filename="a.docx"')).toBe("a.docx");
    expect(dispositionFileName(null)).toBeNull();
  });
});

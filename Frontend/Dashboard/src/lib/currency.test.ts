import { describe, expect, it } from "vitest";
import { currencySymbol, formatCurrency } from "./currency";
import { formatMoney as briefMoney } from "./briefPresentation";
import { formatPerformanceMoney } from "./storePerformance";

describe("store currency formatting", () => {
  it("uses the store's own sign: ₦ for NGN, $ only for dollars", () => {
    expect(formatCurrency(12500, "NGN")).toBe("₦12,500.00");
    expect(formatCurrency(642.3, "USD")).toBe("$642.30");
    expect(formatCurrency(-3.1, "EUR")).toBe("-€3.10");
    expect(formatCurrency(1234.5, "CAD")).toBe("CA$1,234.50");
    expect(formatCurrency(1250, "KES")).toBe("KES 1,250.00");
    expect(formatCurrency(40, "SGD")).toBe("SGD 40.00");
    expect(formatCurrency(1234.5, "JPY")).toBe("¥1,235");
    expect(formatCurrency(42500, "NGN", { compact: true })).toBe("₦42.5K");
    expect(currencySymbol("ngn")).toBe("₦");
  });

  it("never guesses dollars when the currency is unknown", () => {
    expect(formatCurrency(10, null)).toBeNull();
    expect(formatCurrency(10, "")).toBeNull();
    expect(briefMoney(1250, null).exact).toBe("1,250");
    expect(briefMoney(1250, null).exact).not.toContain("$");
  });

  it("brief and performance figures carry the Naira sign", () => {
    expect(briefMoney(1250.5, "NGN").exact).toBe("₦1,250.50");
    expect(briefMoney(42510, "NGN").short).toBe("₦42.5K");
    const perf = formatPerformanceMoney(42510.5, "NGN");
    expect(perf.amount).toBe("₦42,510.50");
    expect(perf.exact).toBe("₦42,510.50 NGN");
    expect(formatPerformanceMoney(1250, "KES").exact).toBe("KES 1,250");
  });
});

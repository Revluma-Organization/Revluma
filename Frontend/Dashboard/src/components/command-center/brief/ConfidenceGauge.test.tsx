import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { ConfidenceGauge } from "@/components/command-center/brief/ConfidenceGauge";

describe("ConfidenceGauge honesty", () => {
  it("prints the number only when a score exists", () => {
    render(<ConfidenceGauge score={42} band="High" />);
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("High confidence, 42 percent");
  });

  it("prints no percentage at all when the backend recorded none", () => {
    render(<ConfidenceGauge score={null} band="High" />);
    const label = screen.getByRole("img").getAttribute("aria-label")!;
    expect(label).toBe("High confidence");
    expect(label).not.toMatch(/percent|%/);
  });
});

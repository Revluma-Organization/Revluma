import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import App from "@/App";

const homepage = readFileSync(resolve(__dirname, "../../../index.html"), "utf8");

describe("pilot-store proof section removal", () => {
  it("does not render the proof section on the landing page", () => {
    render(<App />);
    expect(screen.queryByRole("region", { name: /a real store, audited before and after/i })).not.toBeInTheDocument();
    expect(homepage).not.toContain('id="proof"');
    expect(homepage).not.toContain("A real store, audited before and after.");
  });
});

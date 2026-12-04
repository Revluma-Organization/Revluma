import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Guards the viewport-height contract between the document, React mount point,
 * and dashboard shell. This prevents page background from appearing below the
 * dashboard when the body is taller than the fixed-height app.
 */
const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("shell height contract", () => {
  it("keeps html, body, the React root, and app shell at the same viewport height", () => {
    const baseViewportRule = cssNoComments.match(/html,\s*body,\s*#root\s*\{[^}]*\}/)?.[0] ?? "";
    expect(baseViewportRule).toMatch(/height:\s*100vh/);

    const shellRule = cssNoComments.match(/\.app-h\s*\{[^}]*\}/)?.[0] ?? "";
    expect(shellRule).toMatch(/height:\s*100vh/);
    expect(shellRule).toMatch(/min-height:\s*100vh/);

    const supportsDvh = cssNoComments.match(/@supports\s*\(height:\s*100dvh\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(supportsDvh).toMatch(/html,\s*body,\s*#root\s*\{\s*height:\s*100dvh\s*;?\s*\}/);
    expect(supportsDvh).toMatch(/\.app-h\s*\{\s*height:\s*100dvh\s*;\s*min-height:\s*100dvh\s*;?\s*\}/);
  });
});

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Guards the height contract between <body> and the app shell.
 *
 * This is a stylesheet assertion rather than a rendered one because the bug is
 * purely a CSS cascade interaction (100vh on body against 100dvh on the shell)
 * and jsdom has no layout engine to observe the resulting band. The failure it
 * prevents was measured on a real device: a 199px strip of page background below
 * the app, exposed by scrolling.
 */
const css = readFileSync(resolve(process.cwd(), "src/index.css"), "utf8");
const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

describe("shell height contract", () => {
  it("the body never demands more viewport than the app shell", () => {
    // body { min-height: 100vh } + .app-h { height: 100dvh } = a band of
    // page background below the app on every device where vh > dvh.
    const bodyRule = cssNoComments.match(/body\s*\{[^}]*\}/g)?.join("\n") ?? "";
    expect(bodyRule).toMatch(/min-height:\s*100vh/);
    // So the dvh branch of the shell must also cap the body.
    const supportsDvh = cssNoComments.match(/@supports\s*\(height:\s*100dvh\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(supportsDvh).toMatch(/\.app-h\s*\{\s*height:\s*100dvh\s*;?\s*\}/);
    expect(supportsDvh).toMatch(/body\s*\{\s*min-height:\s*100dvh\s*;?\s*\}/);
  });
});

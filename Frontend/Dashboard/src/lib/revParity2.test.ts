import { describe, expect, it } from "vitest";
import { filterRevShortcuts, keyCap, keysLabel, matchRevShortcut, REV_SHORTCUTS } from "./revShortcuts";
import { cleanQuote, composeQuotedQuestion, MAX_QUOTE_LENGTH, outlineLabel, parseQuotedQuestion } from "./revQuote";
import { chartFileName, serializeChartSvg } from "./revChartExport";

const key = (init: Partial<KeyboardEvent>) => ({ key: "", code: "", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...init });

describe("revShortcuts (ChatGPT web bindings)", () => {
  it("maps Ctrl on Windows/Linux and Cmd on Apple", () => {
    expect(matchRevShortcut(key({ key: "O", code: "KeyO", ctrlKey: true, shiftKey: true }), false)).toBe("new-chat");
    expect(matchRevShortcut(key({ key: "O", code: "KeyO", ctrlKey: true, shiftKey: true }), true)).toBeNull();
    expect(matchRevShortcut(key({ key: "o", code: "KeyO", metaKey: true, shiftKey: true }), true)).toBe("new-chat");
    expect(matchRevShortcut(key({ key: "k", code: "KeyK", metaKey: true }), true)).toBe("search-chats");
  });
  it("reads punctuation by physical key so Shift and layouts do not matter", () => {
    expect(matchRevShortcut(key({ key: ":", code: "Semicolon", ctrlKey: true, shiftKey: true }), false)).toBe("copy-last-code");
    expect(matchRevShortcut(key({ key: "/", code: "Slash", ctrlKey: true }), false)).toBe("show-shortcuts");
    expect(matchRevShortcut(key({ key: "Backspace", code: "Backspace", ctrlKey: true, shiftKey: true }), false)).toBe("delete-chat");
    expect(matchRevShortcut(key({ key: "S", code: "KeyS", ctrlKey: true, shiftKey: true }), false)).toBe("toggle-history");
  });
  it("separates Escape (stop) from Shift+Escape (focus) and ignores Alt and IME composition", () => {
    expect(matchRevShortcut(key({ key: "Escape" }), false)).toBe("stop-generating");
    expect(matchRevShortcut(key({ key: "Escape", shiftKey: true }), false)).toBe("focus-composer");
    expect(matchRevShortcut(key({ key: "k", ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(matchRevShortcut({ ...key({ key: "k", ctrlKey: true }), isComposing: true }, false)).toBeNull();
    expect(matchRevShortcut(key({ key: "a", ctrlKey: true }), false)).toBeNull();
  });
  it("renders key caps per platform and filters by label, group or key", () => {
    expect(keyCap("Mod", true)).toBe("⌘");
    expect(keyCap("Mod", false)).toBe("Ctrl");
    expect(keysLabel(["Mod", "Shift", "O"], false)).toBe("Control+Shift+O");
    expect(filterRevShortcuts("", false)).toHaveLength(REV_SHORTCUTS.length);
    expect(filterRevShortcuts("coding", false).map(entry => entry.id)).toEqual(["copy-code"]);
    const ctrlK = filterRevShortcuts("ctrl k", false).map(entry => entry.id);
    expect(ctrlK).toContain("search");
    expect(ctrlK).not.toContain("copy-code");
    expect(filterRevShortcuts("delete", false).map(entry => entry.id)).toEqual(["delete"]);
    expect(filterRevShortcuts("zzz", false)).toEqual([]);
  });
});

describe("revQuote (Ask Rev about a passage)", () => {
  it("cleans a DOM selection: trims, collapses spaces and blank-line runs", () => {
    expect(cleanQuote("  Refund rate \u00a0 rose\n\n\n\nto 4.2%  ")).toBe("Refund rate rose\n\nto 4.2%");
  });
  it("shortens long passages at a word boundary", () => {
    const long = "word ".repeat(400);
    const cleaned = cleanQuote(long);
    expect(cleaned.length).toBeLessThanOrEqual(MAX_QUOTE_LENGTH + 1);
    expect(cleaned.endsWith("…")).toBe(true);
  });
  it("round-trips a quoted question", () => {
    const sent = composeQuotedQuestion("Refund rate rose\nto 4.2%", " Why? ", 2000);
    expect(sent).toBe("> Refund rate rose\n> to 4.2%\n\nWhy?");
    expect(parseQuotedQuestion(sent)).toEqual({ quote: "Refund rate rose\nto 4.2%", question: "Why?" });
  });
  it("never exceeds the question limit and never shortens the question", () => {
    const question = "q".repeat(1900);
    const sent = composeQuotedQuestion("p".repeat(600), question, 2000);
    expect(sent.length).toBeLessThanOrEqual(2000);
    expect(sent.endsWith(question)).toBe(true);
    expect(composeQuotedQuestion("passage", "q".repeat(1990), 2000)).toBe("q".repeat(1990));
  });
  it("labels outline entries with the question only, on one line", () => {
    expect(outlineLabel("> passage\n\nWhy did\n refunds rise?")).toBe("Why did refunds rise?");
    expect(outlineLabel("x".repeat(100))).toHaveLength(80);
  });
  it("leaves ordinary questions and a lone blockquote untouched", () => {
    expect(parseQuotedQuestion("Why?")).toEqual({ quote: null, question: "Why?" });
    expect(parseQuotedQuestion("> only a quote")).toEqual({ quote: null, question: "> only a quote" });
    expect(parseQuotedQuestion("> a\nno blank line")).toEqual({ quote: null, question: "> a\nno blank line" });
  });
});

describe("revChartExport", () => {
  it("names the file after the series and the day", () => {
    expect(chartFileName("Net sales (€)", new Date("2026-12-09T10:00:00Z"))).toBe("rev-net-sales-2026-12-09.png");
    expect(chartFileName("Försäljning", new Date("2026-12-09T10:00:00Z"))).toBe("rev-forsaljning-2026-12-09.png");
    expect(chartFileName(undefined, new Date("2026-12-09T10:00:00Z"))).toBe("rev-chart-2026-12-09.png");
  });
  it("serialises a standalone, sized SVG document", () => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "rect"));
    const markup = serializeChartSvg(svg, 320, 180);
    expect(markup).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(markup).toContain('width="320"');
    expect(markup).toContain('viewBox="0 0 320 180"');
    expect(markup).toContain("<rect");
    // The live chart is never mutated.
    expect(svg.getAttribute("width")).toBeNull();
  });
});

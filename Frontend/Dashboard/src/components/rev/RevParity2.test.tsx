import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { RevFeedbackPanel } from "./RevFeedbackPanel";
import { RevMessageEditor } from "./RevMessageEditor";
import { RevShortcutsDialog } from "./RevShortcutsDialog";
import { RevTurnOutline, OUTLINE_MEDIA } from "./RevTurnOutline";
import { RevAskAboutSelection, RevComposerQuote } from "./RevAskAboutSelection";

const realMatchMedia = window.matchMedia;
afterEach(() => { window.matchMedia = realMatchMedia; vi.restoreAllMocks(); });

describe("RevFeedbackPanel", () => {
  it("needs a reason, sends the trimmed comment, and reports failure honestly", async () => {
    const onSubmit = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    render(<RevFeedbackPanel onSubmit={onSubmit} onClose={() => {}} />);
    const submit = screen.getByRole("button", { name: "Submit" });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: "Didn't follow instructions" }));
    expect(screen.getByRole("radio", { name: "Didn't follow instructions" })).toHaveAttribute("aria-checked", "true");
    fireEvent.change(screen.getByPlaceholderText("Add details (optional)"), { target: { value: "  Asked for EUR  " } });
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be sent");
    expect(onSubmit).toHaveBeenLastCalledWith("instructions", "Asked for EUR");
    fireEvent.click(submit);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });
  it("closes on Escape or the close button", () => {
    const onClose = vi.fn();
    render(<RevFeedbackPanel onSubmit={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("radio", { name: "Too long" }), { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Close feedback" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("RevMessageEditor", () => {
  it("focuses the edit, sends trimmed text on Enter, keeps Shift+Enter as a new line", () => {
    const onSend = vi.fn();
    render(<RevMessageEditor initial="Old question" maxLength={2000} onCancel={() => {}} onSend={onSend} />);
    const field = screen.getByRole("textbox", { name: "Edit your question" });
    expect(field).toHaveFocus();
    fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "  New question " } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("New question");
  });
  it("disables Send for an empty edit", () => {
    render(<RevMessageEditor initial="x" maxLength={2000} onCancel={() => {}} onSend={() => {}} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Edit your question" }), { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });
});

describe("RevShortcutsDialog", () => {
  it("lists every group and filters as you type", () => {
    render(<RevShortcutsDialog open onOpenChange={() => {}} />);
    for (const group of ["Chat", "Navigation", "Coding", "Other"]) expect(screen.getByRole("region", { name: group })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Search shortcuts" }), { target: { value: "nothing-matches" } });
    expect(screen.getByRole("status")).toHaveTextContent("No shortcuts match");
  });
});

describe("RevTurnOutline", () => {
  const items = Array.from({ length: 5 }, (_, index) => ({ id: `q${index}`, label: `Question ${index + 1}` }));
  const desktop = (matches: boolean) => {
    window.matchMedia = ((query: string) => ({
      matches: query === OUTLINE_MEDIA ? matches : false, media: query, onchange: null,
      addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  };
  it("appears only on desktop once there are five questions", () => {
    const box = createRef<HTMLDivElement>();
    desktop(false);
    const { rerender } = render(<div ref={box}><RevTurnOutline items={items} scrollBox={box} onJump={() => {}} /></div>);
    expect(screen.queryByRole("navigation", { name: "Conversation outline" })).toBeNull();
    desktop(true);
    rerender(<div ref={box}><RevTurnOutline key="d" items={items.slice(0, 4)} scrollBox={box} onJump={() => {}} /></div>);
    expect(screen.queryByRole("navigation", { name: "Conversation outline" })).toBeNull();
    rerender(<div ref={box}><RevTurnOutline key="d" items={items} scrollBox={box} onJump={() => {}} /></div>);
    expect(screen.getByRole("navigation", { name: "Conversation outline" })).toBeInTheDocument();
  });
  it("jumps to a question and marks it current", () => {
    desktop(true);
    const box = createRef<HTMLDivElement>();
    const onJump = vi.fn();
    render(<div ref={box}><RevTurnOutline items={items} scrollBox={box} onJump={onJump} /></div>);
    fireEvent.click(screen.getByRole("button", { name: "Question 3" }));
    expect(onJump).toHaveBeenCalledWith("q2");
    expect(screen.getByRole("button", { name: "Question 3" })).toHaveAttribute("aria-current", "true");
  });
});

describe("RevAskAboutSelection", () => {
  it("offers Ask Rev for a selection inside one answer and hands over the passage", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { callback(0); return 1; });
    const scope = createRef<HTMLDivElement>();
    const onAsk = vi.fn();
    render(<div ref={scope}><div data-rev-answer=""><p>Refund rate rose to 4.2%</p></div><RevAskAboutSelection scope={scope} onAsk={onAsk} /></div>);
    const text = screen.getByText("Refund rate rose to 4.2%").firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 11);
    range.getBoundingClientRect = () => ({ top: 200, bottom: 220, left: 100, right: 220, width: 120, height: 20, x: 100, y: 200, toJSON: () => ({}) });
    const removeAllRanges = vi.fn();
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false, rangeCount: 1, toString: () => "Refund rate", getRangeAt: () => range, removeAllRanges,
    } as unknown as Selection);
    act(() => { document.dispatchEvent(new Event("selectionchange")); });
    fireEvent.click(await screen.findByRole("button", { name: "Ask Rev" }));
    expect(onAsk).toHaveBeenCalledWith("Refund rate");
    expect(removeAllRanges).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Ask Rev" })).toBeNull();
  });
  it("ignores selections outside an answer", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { callback(0); return 1; });
    const scope = createRef<HTMLDivElement>();
    render(<div ref={scope}><p>Merchant question</p><RevAskAboutSelection scope={scope} onAsk={() => {}} /></div>);
    const text = screen.getByText("Merchant question").firstChild!;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 8);
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false, rangeCount: 1, toString: () => "Merchant", getRangeAt: () => range, removeAllRanges: () => {},
    } as unknown as Selection);
    act(() => { document.dispatchEvent(new Event("selectionchange")); });
    expect(screen.queryByRole("button", { name: "Ask Rev" })).toBeNull();
  });
  it("shows the pending quote and removes it", () => {
    const onRemove = vi.fn();
    render(<RevComposerQuote text="Refund rate rose" onRemove={onRemove} />);
    expect(screen.getByText("Refund rate rose")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove quote" }));
    expect(onRemove).toHaveBeenCalled();
  });
});

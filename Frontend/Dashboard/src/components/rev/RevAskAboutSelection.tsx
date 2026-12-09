import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { TextQuote } from "lucide-react";

/**
 * "Ask Rev" on highlighted answer text (ChatGPT web: highlight a passage in a
 * reply and an "Ask ChatGPT" button appears above it; choosing it puts the
 * passage in a grey quote above the message box).
 *
 * Only selections fully inside one Rev answer (`[data-rev-answer]`) inside
 * `scope` qualify, so questions, buttons and the composer never trigger it.
 * The button keeps the selection alive (pointerdown is prevented) and hides
 * on scroll, Escape, or when the selection collapses.
 */
export function RevAskAboutSelection({ scope, onAsk, disabled = false, dark = false }: {
  scope: React.RefObject<HTMLElement>;
  onAsk: (text: string) => void;
  disabled?: boolean;
  dark?: boolean;
}) {
  const [anchor, setAnchor] = useState<{ x: number; y: number; below: boolean; text: string } | null>(null);
  const frame = useRef<number | null>(null);

  const measure = useCallback(() => {
    frame.current = null;
    const root = scope.current;
    const selection = typeof window === "undefined" ? null : window.getSelection();
    if (disabled || !root || !selection || selection.isCollapsed || selection.rangeCount === 0) { setAnchor(null); return; }
    const text = selection.toString().trim();
    if (text.length < 2) { setAnchor(null); return; }
    const range = selection.getRangeAt(0);
    const owner = (node: Node | null) => (node instanceof Element ? node : node?.parentElement ?? null)?.closest("[data-rev-answer]") ?? null;
    const startAnswer = owner(range.startContainer);
    if (!startAnswer || startAnswer !== owner(range.endContainer) || !root.contains(startAnswer)) { setAnchor(null); return; }
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) { setAnchor(null); return; }
    const below = rect.top < 56;
    const x = Math.min(Math.max(rect.left + rect.width / 2, 64), window.innerWidth - 64);
    setAnchor({ x, y: below ? rect.bottom + 8 : rect.top - 8, below, text });
  }, [disabled, scope]);

  useEffect(() => {
    const schedule = () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = window.requestAnimationFrame(measure);
    };
    const hide = () => setAnchor(null);
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") hide(); };
    document.addEventListener("selectionchange", schedule);
    document.addEventListener("pointerup", schedule);
    document.addEventListener("keyup", schedule);
    document.addEventListener("keydown", onKey);
    const root = scope.current;
    root?.addEventListener("scroll", hide, { passive: true });
    window.addEventListener("resize", hide);
    return () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      document.removeEventListener("selectionchange", schedule);
      document.removeEventListener("pointerup", schedule);
      document.removeEventListener("keyup", schedule);
      document.removeEventListener("keydown", onKey);
      root?.removeEventListener("scroll", hide);
      window.removeEventListener("resize", hide);
    };
  }, [measure, scope]);

  useEffect(() => { if (disabled) setAnchor(null); }, [disabled]);

  if (!anchor || typeof document === "undefined") return null;
  return createPortal(
    <button
      type="button"
      data-rev-ask-selection=""
      className="rev-cg rev-ask-selection"
      data-tone={dark ? "dark" : "light"}
      style={{ left: anchor.x, top: anchor.y, transform: anchor.below ? "translate(-50%, 0)" : "translate(-50%, -100%)" }}
      onPointerDown={event => event.preventDefault()}
      onMouseDown={event => event.preventDefault()}
      onClick={() => {
        const text = anchor.text;
        setAnchor(null);
        window.getSelection()?.removeAllRanges();
        onAsk(text);
      }}
    >
      <TextQuote size={15} aria-hidden="true" />
      Ask Rev
    </button>,
    document.body,
  );
}

/** The quoted passage above the message box, removable before sending. */
export function RevComposerQuote({ text, onRemove }: { text: string; onRemove: () => void }) {
  return (
    <div className="rev-composer-quote" data-rev-composer-quote="">
      <TextQuote size={15} aria-hidden="true" className="mt-[3px] shrink-0" />
      <p className="rev-composer-quote-text"><span className="sr-only">Quoting: </span>{text}</p>
      <button type="button" onClick={onRemove} aria-label="Remove quote" title="Remove quote" className="rev-composer-quote-x">
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
      </button>
    </div>
  );
}

export default RevAskAboutSelection;

import { useCallback, useEffect, useState } from "react";

export interface RevOutlineItem {
  /** Message id; the turn element carries `data-rev-turn-id` with it. */
  id: string;
  label: string;
}

/** ChatGPT shows the outline once a chat has 5 or more responses. */
export const OUTLINE_MIN_TURNS = 5;
/** Web/desktop only, like ChatGPT (matches the CSS breakpoint). */
export const OUTLINE_MEDIA = "(min-width: 1024px)";

function useDesktop(): boolean {
  const query = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(OUTLINE_MEDIA).matches;
  const [matches, setMatches] = useState(query);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const list = window.matchMedia(OUTLINE_MEDIA);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.("change", update);
    return () => list.removeEventListener?.("change", update);
  }, []);
  return matches;
}

/**
 * Conversation outline (ChatGPT web, Jun 2026: long chats get a set of short
 * lines at the right middle of the screen; hovering expands them into the
 * list of questions and clicking one jumps to it). Desktop widths only, like
 * ChatGPT. The line for the question currently in view is emphasised.
 */
export function RevTurnOutline({ items, scrollBox, onJump }: {
  items: RevOutlineItem[];
  scrollBox: React.RefObject<HTMLElement>;
  onJump: (id: string) => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const desktop = useDesktop();
  const shown = desktop && items.length >= OUTLINE_MIN_TURNS;

  const track = useCallback(() => {
    const box = scrollBox.current;
    if (!box || items.length === 0) return;
    const top = box.getBoundingClientRect().top + 96;
    const nodes = new Map<string, HTMLElement>();
    box.querySelectorAll<HTMLElement>("[data-rev-turn-id]").forEach(node => nodes.set(node.dataset.revTurnId ?? "", node));
    let current: string | null = items[0].id;
    for (const item of items) {
      const node = nodes.get(item.id);
      if (!node) continue;
      if (node.getBoundingClientRect().top <= top) current = item.id;
      else break;
    }
    setActiveId(current);
  }, [items, scrollBox]);

  useEffect(() => {
    const box = scrollBox.current;
    if (!box || !shown) return;
    track();
    box.addEventListener("scroll", track, { passive: true });
    return () => box.removeEventListener("scroll", track);
  }, [scrollBox, track, shown]);

  if (!shown) return null;
  return (
    <nav aria-label="Conversation outline" className="rev-outline" data-rev-outline="">
      <ol className="rev-outline-list">
        {items.map(item => (
          <li key={item.id}>
            <button type="button" className="rev-outline-item" aria-current={item.id === activeId ? "true" : undefined}
              onClick={() => { setActiveId(item.id); onJump(item.id); }} title={item.label}>
              <span className="rev-outline-line" aria-hidden="true" />
              <span className="rev-outline-label">{item.label}</span>
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export default RevTurnOutline;

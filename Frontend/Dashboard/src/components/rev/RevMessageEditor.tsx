import { useLayoutEffect, useRef, useState } from "react";

/**
 * Inline edit of a sent question (ChatGPT web: the pencil under your message
 * turns it into an editable box with Cancel and Send, in place).
 *
 * Rev conversations are a single persisted thread, so Send asks the edited
 * question as a new turn at the end and keeps the earlier messages; the
 * caption says so rather than implying the old answer is replaced.
 */
export function RevMessageEditor({ initial, maxLength, onCancel, onSend }: {
  initial: string;
  maxLength: number;
  onCancel: () => void;
  onSend: (text: string) => void;
}) {
  const [value, setValue] = useState(initial);
  const field = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight || 0, 320)}px`;
  }, [value]);

  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    node.focus();
    const end = node.value.length;
    try { node.setSelectionRange(end, end); } catch { /* not focusable */ }
  }, []);

  const trimmed = value.trim();
  const canSend = trimmed.length > 0 && trimmed.length <= maxLength;

  return (
    <div className="rev-message-editor" data-rev-message-editor="">
      <textarea ref={field} value={value} maxLength={maxLength} rows={1} aria-label="Edit your question"
        onChange={event => setValue(event.target.value)}
        onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCancel(); }
          else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (canSend) onSend(trimmed);
          }
        }}
        className="rev-message-editor-field" />
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-[0.75rem]" style={{ color: "var(--cg-text-3)" }}>
          Sends as a new question. Earlier messages stay.
        </span>
        <button type="button" onClick={onCancel} className="rev-btn-secondary">Cancel</button>
        <button type="button" onClick={() => canSend && onSend(trimmed)} disabled={!canSend} className="rev-btn-primary">Send</button>
      </div>
    </div>
  );
}

export default RevMessageEditor;

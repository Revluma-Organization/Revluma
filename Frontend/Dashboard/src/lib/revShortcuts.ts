/**
 * Rev Intell keyboard shortcuts (ChatGPT web parity, Dec 2026).
 *
 * The bindings mirror ChatGPT's published web shortcuts so a merchant's muscle
 * memory carries over: Ctrl/Cmd+Shift+O new chat, Ctrl/Cmd+K search chats,
 * Ctrl/Cmd+Shift+S toggle the history panel, Shift+Esc focus the composer,
 * Ctrl/Cmd+Shift+; copy the last code block, Ctrl/Cmd+Shift+Backspace delete
 * the chat (with confirmation) and Ctrl/Cmd+/ open the searchable list.
 * See docs/rev-intell-chatgpt-ui-study.md §9 and §11 for the sources.
 *
 * Matching uses `event.code` for punctuation (";" and "/") because the
 * produced `event.key` changes with Shift and keyboard layout.
 */

export type RevShortcutAction =
  | "new-chat"
  | "search-chats"
  | "toggle-history"
  | "focus-composer"
  | "copy-last-code"
  | "delete-chat"
  | "show-shortcuts"
  | "stop-generating";

export type RevShortcutGroup = "Chat" | "Navigation" | "Coding" | "Other";

export interface RevShortcutEntry {
  id: string;
  label: string;
  group: RevShortcutGroup;
  /** Key caps, in order; "Mod" renders as ⌘ on Apple platforms and Ctrl elsewhere. */
  keys: string[];
  /** Present when the page handles it globally; absent for composer-only keys. */
  action?: RevShortcutAction;
}

export const REV_SHORTCUTS: readonly RevShortcutEntry[] = [
  { id: "send", label: "Send message", group: "Chat", keys: ["Enter"] },
  { id: "newline", label: "New line", group: "Chat", keys: ["Shift", "Enter"] },
  { id: "new-chat", label: "New chat", group: "Chat", keys: ["Mod", "Shift", "O"], action: "new-chat" },
  { id: "stop", label: "Stop generating", group: "Chat", keys: ["Esc"], action: "stop-generating" },
  { id: "recall", label: "Edit your last question (empty message box)", group: "Chat", keys: ["↑"] },
  { id: "suggestion", label: "Use the suggested message", group: "Chat", keys: ["Tab"] },
  { id: "focus", label: "Focus the message box", group: "Navigation", keys: ["Shift", "Esc"], action: "focus-composer" },
  { id: "search", label: "Search conversations", group: "Navigation", keys: ["Mod", "K"], action: "search-chats" },
  { id: "history", label: "Show or hide conversation history", group: "Navigation", keys: ["Mod", "Shift", "S"], action: "toggle-history" },
  { id: "copy-code", label: "Copy the last code block", group: "Coding", keys: ["Mod", "Shift", ";"], action: "copy-last-code" },
  { id: "delete", label: "Delete this conversation", group: "Other", keys: ["Mod", "Shift", "Backspace"], action: "delete-chat" },
  { id: "shortcuts", label: "Show keyboard shortcuts", group: "Other", keys: ["Mod", "/"], action: "show-shortcuts" },
];

export const REV_SHORTCUT_GROUPS: readonly RevShortcutGroup[] = ["Chat", "Navigation", "Coding", "Other"];

export function isApplePlatform(nav: Pick<Navigator, "platform" | "userAgent"> | undefined =
  typeof navigator === "undefined" ? undefined : navigator): boolean {
  if (!nav) return false;
  return /Mac|iPhone|iPad|iPod/i.test(nav.platform || "") || /Mac OS X|iPhone|iPad/i.test(nav.userAgent || "");
}

/** Human key cap for display ("Mod" → ⌘ or Ctrl, "Shift" → ⇧ on Apple). */
export function keyCap(key: string, apple = isApplePlatform()): string {
  if (key === "Mod") return apple ? "⌘" : "Ctrl";
  if (key === "Shift") return apple ? "⇧" : "Shift";
  if (key === "Backspace") return apple ? "⌫" : "Backspace";
  return key;
}

/** Accessible description of a binding, e.g. "Control+Shift+O". */
export function keysLabel(keys: string[], apple = isApplePlatform()): string {
  return keys.map(key => (key === "Mod" ? (apple ? "Command" : "Control") : key === "Esc" ? "Escape" : key)).join("+");
}

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey"> & { isComposing?: boolean };

/**
 * Resolve a keydown to a page-level shortcut, or null. Pure: the page decides
 * whether the action is currently allowed (dialogs open, a turn running).
 */
export function matchRevShortcut(event: KeyLike, apple = isApplePlatform()): RevShortcutAction | null {
  if (event.isComposing || event.altKey) return null;
  const mod = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const key = (event.key || "").toLowerCase();
  if (!mod) {
    if (key === "escape" && !event.ctrlKey && !event.metaKey) return event.shiftKey ? "focus-composer" : "stop-generating";
    return null;
  }
  if (event.shiftKey) {
    if (key === "o" || event.code === "KeyO") return "new-chat";
    if (key === "s" || event.code === "KeyS") return "toggle-history";
    if (event.code === "Semicolon" || key === ";" || key === ":") return "copy-last-code";
    if (key === "backspace" || key === "delete") return "delete-chat";
    return null;
  }
  if (key === "k" || event.code === "KeyK") return "search-chats";
  if (event.code === "Slash" || key === "/") return "show-shortcuts";
  return null;
}

/**
 * Case-insensitive filter over label, group and key names. Every typed word
 * must start a word of the entry ("ctrl k" finds Search, not "block").
 */
export function filterRevShortcuts(query: string, apple = isApplePlatform()): RevShortcutEntry[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...REV_SHORTCUTS];
  return REV_SHORTCUTS.filter(entry => {
    const words = [entry.label, entry.group, ...entry.keys, ...entry.keys.map(key => keyCap(key, apple)), keysLabel(entry.keys, apple)]
      .join(" ").toLowerCase().split(/[\s+]+/).filter(Boolean);
    return needle.split(/[\s+]+/).filter(Boolean).every(part => words.some(word => word.startsWith(part)));
  });
}

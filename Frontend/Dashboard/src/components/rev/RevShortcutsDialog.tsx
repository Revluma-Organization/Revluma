import { useMemo, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Search, X } from "lucide-react";
import {
  REV_SHORTCUT_GROUPS, filterRevShortcuts, isApplePlatform, keyCap, keysLabel,
} from "@/lib/revShortcuts";

/**
 * Keyboard shortcuts panel (ChatGPT web: Ctrl/Cmd+/ opens a searchable list
 * grouped as Chat, Navigation, Coding and Other). Radix Dialog supplies the
 * focus trap, Escape and focus return.
 */
export function RevShortcutsDialog({ open, onOpenChange, dark = false }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dark?: boolean;
}) {
  const [query, setQuery] = useState("");
  const apple = isApplePlatform();
  const results = useMemo(() => filterRevShortcuts(query, apple), [query, apple]);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={next => { if (!next) setQuery(""); onOpenChange(next); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="rev-cg fixed inset-0 z-[210]" data-tone={dark ? "dark" : "light"}
          style={{ background: "rgba(0,0,0,0.45)" }} />
        <DialogPrimitive.Content
          data-rev-modal=""
          data-rev-shortcuts=""
          data-tone={dark ? "dark" : "light"}
          aria-describedby={undefined}
          className="rev-cg rev-dialog fixed left-1/2 top-1/2 z-[211] flex max-h-[min(640px,88dvh)] w-[min(560px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden"
        >
          <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-5">
            <DialogPrimitive.Title className="m-0 text-[1.0625rem] font-semibold" style={{ color: "var(--cg-text)" }}>
              Keyboard shortcuts
            </DialogPrimitive.Title>
            <DialogPrimitive.Close aria-label="Close keyboard shortcuts" className="rev-dialog-x">
              <X size={18} aria-hidden="true" />
            </DialogPrimitive.Close>
          </div>
          <label className="rev-dialog-search mx-5 mb-2 flex min-h-10 items-center gap-2 rounded-xl px-3" style={{ background: "var(--cg-a05)" }}>
            <Search size={15} aria-hidden="true" style={{ color: "var(--cg-text-3)" }} />
            <input
              autoFocus
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="Search shortcuts"
              aria-label="Search shortcuts"
              className="w-full min-w-0 bg-transparent text-[0.875rem] outline-none placeholder:text-[var(--cg-text-3)]"
              style={{ color: "var(--cg-text)" }}
            />
          </label>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
            {results.length === 0 && (
              <p role="status" className="py-8 text-center text-[0.875rem]" style={{ color: "var(--cg-text-2)" }}>
                No shortcuts match “{query.trim()}”.
              </p>
            )}
            {REV_SHORTCUT_GROUPS.map(group => {
              const entries = results.filter(entry => entry.group === group);
              if (entries.length === 0) return null;
              return (
                <section key={group} aria-label={group} className="pt-3">
                  <h3 className="m-0 mb-1 text-[0.75rem] font-medium" style={{ color: "var(--cg-text-3)" }}>{group}</h3>
                  <ul className="m-0 list-none p-0">
                    {entries.map(entry => (
                      <li key={entry.id} className="flex min-h-10 items-center justify-between gap-4 border-b py-1.5 last:border-b-0"
                        style={{ borderColor: "var(--cg-border)" }}>
                        <span className="text-[0.875rem]" style={{ color: "var(--cg-text)" }}>{entry.label}</span>
                        <span className="flex shrink-0 items-center gap-1" aria-label={keysLabel(entry.keys, apple)}>
                          {entry.keys.map(key => <kbd key={key} className="rev-kbd" aria-hidden="true">{keyCap(key, apple)}</kbd>)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export default RevShortcutsDialog;

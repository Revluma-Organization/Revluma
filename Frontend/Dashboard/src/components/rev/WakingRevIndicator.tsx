/**
 * "Waking Rev Intelligence…" — the cold-start indicator.
 *
 * Rev's reasoning service runs on Render's free plan and sleeps after 15 idle
 * minutes. The first question of the day therefore waits up to ~90 seconds
 * before Python answers. Before this component, that wait was an unexplained
 * pause in a pulsing-dot loader, which reads as a hang.
 *
 * Design:
 *   - It replaces the normal "thinking" indicator, it does not stack on it: the
 *     merchant is waiting for one thing, so there is one status line.
 *   - No countdown and no ETA. The server cannot predict a hosting cold start,
 *     so the copy names the wait and says the question is saved. Once the
 *     server's own upper bound passes, it stops implying it will be quick.
 *   - The wording is honest about why: sleeping when idle "keeps costs down".
 *     A merchant who understands the trade-off tolerates the wait far better
 *     than one who thinks the product is broken.
 *   - role="status" + aria-live="polite": screen readers hear the state change
 *     once, and the animation is aria-hidden.
 *   - prefers-reduced-motion: the dots stop, the text remains (see .rv-dots).
 */
import { useEffect, useState } from "react";
import { Moon, Wifi } from "lucide-react";
import { RevDotLoader } from "@/components/rev/RevDotLoader";
import {
  WAKING_REV_DETAIL,
  WAKING_REV_LABEL,
  WAKING_REV_OVERDUE,
  isWarmingOverdue,
  type WarmingState,
} from "@/lib/revReadiness";

/** How often to re-check whether the wait has outlived its own upper bound. */
const OVERDUE_TICK_MS = 5_000;

export function WakingRevIndicator({
  warming,
  startedAt,
  isDark = false,
}: {
  /** When set, the stream told us this turn is waiting on a cold start. */
  warming?: WarmingState | null;
  /** Wall clock (ms) the wait began; defaults to mount time. */
  startedAt?: number;
  isDark?: boolean;
}) {
  const [began] = useState(() => startedAt ?? Date.now());
  const [overdue, setOverdue] = useState(false);

  useEffect(() => {
    if (!warming) return undefined;
    const check = () => setOverdue(isWarmingOverdue(warming, Date.now() - began));
    check();
    const timer = window.setInterval(check, OVERDUE_TICK_MS);
    return () => window.clearInterval(timer);
  }, [warming, began]);

  const muted = isDark ? "rgba(235,235,245,0.62)" : "#667085";
  const body = isDark ? "rgba(235,235,245,0.86)" : "#344054";

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={WAKING_REV_LABEL}
      data-rev-waking={overdue ? "overdue" : "warming"}
      className="flex flex-col gap-2 py-1"
      style={{ maxWidth: "34rem" }}
    >
      <div className="flex items-center gap-3">
        {/* The same ripple used for a normal wait: the shape of the wait has not
            changed, only the explanation next to it. */}
        <RevDotLoader size={28} showHint={false} announce={false} />
        <span className="text-[0.9375rem] font-medium leading-6" style={{ color: body }}>
          {WAKING_REV_LABEL}
        </span>
      </div>
      <p className="flex items-start gap-1.5 text-[0.8125rem] leading-5" style={{ color: muted }}>
        {overdue ? (
          <>
            <Wifi size={13} aria-hidden="true" style={{ flexShrink: 0, marginTop: 3 }} />
            <span>{WAKING_REV_OVERDUE}</span>
          </>
        ) : (
          <>
            <Moon size={13} aria-hidden="true" style={{ flexShrink: 0, marginTop: 3 }} />
            <span>{WAKING_REV_DETAIL}</span>
          </>
        )}
      </p>
    </div>
  );
}

export default WakingRevIndicator;

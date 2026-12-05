import { useEffect, useState, type ReactNode } from "react";
import { useCommandCenter } from "@/hooks/useCommandCenter";
import { FAILURE_MESSAGES, RETRYABLE_KINDS } from "@/lib/commandCenterError";
import type { CommandCenterData } from "@/components/command-center/types";
import { cn } from "@/lib/utils";

/**
 * The shared lifecycle for every screen built on the command-center payload.
 *
 * Today's Brief and Store Performance are now their own screens, but they read
 * the same single endpoint the Command Center reads — the data contract did not
 * split, only the presentation did. This gate exists so the loading, failure and
 * "no data" states are written **once** rather than copied per page, which is
 * how three screens end up disagreeing about what an empty response means.
 *
 * It renders `children` only when there is data, and never invents a value
 * while it is waiting.
 */
export interface CommandCenterPageState {
  data: CommandCenterData;
  refreshing: boolean;
  announcement: string | null;
  refetch: (force?: boolean) => void | Promise<unknown>;
}

export function CommandCenterPageGate({
  children,
  skeletonLabel,
}: {
  children: (state: CommandCenterPageState) => ReactNode;
  /** Announced to screen readers while the first payload loads. */
  skeletonLabel: string;
}) {
  const { data, loading, refreshing, failure, announcement, refetch } = useCommandCenter();

  if (loading && !data) {
    return (
      <div className="space-y-4" role="status" aria-label={skeletonLabel}>
        <div className="h-7 w-56 animate-pulse rounded bg-dc-surface-low motion-reduce:animate-none" />
        <div className="h-4 w-80 max-w-full animate-pulse rounded bg-dc-surface-low motion-reduce:animate-none" />
        <div className="h-[320px] animate-pulse rounded-lg border border-dc-outline-variant bg-dc-surface-lowest motion-reduce:animate-none" />
        <span className="sr-only">{skeletonLabel}</span>
      </div>
    );
  }

  if (!data) {
    return (
      <div
        role="status"
        className="min-w-0 rounded-lg border border-dashed border-dc-outline-variant bg-dc-surface-lowest px-4 py-6"
      >
        <p className="text-[13.5px] font-semibold text-dc-on-surface">
          {failure ? FAILURE_MESSAGES[failure.kind].title : "Nothing to show yet"}
        </p>
        <p className="mt-1 max-w-[60ch] text-[12px] leading-[1.6] text-dc-on-surface-variant">
          {failure
            ? FAILURE_MESSAGES[failure.kind].body
            : "No business snapshot is available for this store yet. Nothing is estimated while it is missing."}
        </p>
        {failure && RETRYABLE_KINDS.has(failure.kind) && (
          <button
            type="button"
            onClick={() => void refetch(true)}
            className="mt-3 inline-flex min-h-8 cursor-pointer items-center rounded-md border border-dc-outline-variant bg-dc-surface-lowest px-3 text-[12px] font-semibold text-dc-on-surface transition-colors hover:bg-dc-surface-low focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
          >
            Try again
          </button>
        )}
      </div>
    );
  }

  return (
    <>
      <div aria-live="polite" className="sr-only">
        {announcement}
      </div>
      {children({ data, refreshing, announcement, refetch })}
    </>
  );
}

/**
 * A background failure banner for pages that already have data.
 *
 * Deliberately quieter than the Command Center's: on a single-purpose screen the
 * failure is not competing with five other bands for attention, so it states
 * what happened and offers a retry without repeating the whole page header.
 */
export function BackgroundFailureNotice({
  failure,
  onRetry,
}: {
  failure: NonNullable<ReturnType<typeof useCommandCenter>["failure"]> | null;
  onRetry: () => void;
}) {
  const [waiting, setWaiting] = useState<number>(0);

  useEffect(() => {
    if (!failure || failure.kind !== "rate_limited" || failure.retryAfterSeconds == null) {
      setWaiting(0);
      return;
    }
    setWaiting(failure.retryAfterSeconds);
    const tick = window.setInterval(() => setWaiting((v) => (v > 0 ? v - 1 : 0)), 1000);
    return () => window.clearInterval(tick);
  }, [failure]);

  if (!failure) return null;
  const message = FAILURE_MESSAGES[failure.kind];
  const canRetry =
    (RETRYABLE_KINDS.has(failure.kind) || failure.kind === "rate_limited") &&
    waiting === 0;

  return (
    <div
      role="alert"
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-lg border border-dc-error/40 bg-dc-error-container/25 p-3 text-[12px] text-dc-on-error-container sm:flex-row sm:items-center sm:justify-between",
      )}
    >
      <div className="min-w-0">
        <p className="font-semibold">{message.title}</p>
        <p className="mt-0.5 leading-5 opacity-90">
          {message.body}
          {failure.kind === "rate_limited" && waiting > 0
            ? ` Retry available in ${waiting}s.`
            : ""}
        </p>
      </div>
      {canRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 cursor-pointer rounded-md border border-current/25 bg-dc-surface-lowest/70 px-2.5 py-1 text-[11.5px] font-semibold transition-colors hover:bg-dc-surface-lowest focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-dc-primary focus-visible:ring-offset-2"
        >
          Try again
        </button>
      )}
    </div>
  );
}

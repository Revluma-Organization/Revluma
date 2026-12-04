import { useInRouterContext, useNavigate } from "react-router-dom";
import type { CommandCenterData } from "./types";
import { PriorityQueueCard } from "./PriorityQueueCard";

/**
 * `PriorityFindings` — the priorities surface as other command-center code
 * (and its design tests) import it.
 *
 * Stage 7 moved the presentation to the design's `PriorityQueueCard`; this
 * adapter keeps the established module API so callers did not have to change.
 * The queue inside it carries the `priority-finding` anchor and the
 * `Today's Priorities` heading, exactly as before.
 */
export interface TopPrioritiesSectionProps {
  data: CommandCenterData | null;
  loading?: boolean;
  refreshing?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** Retained for call-site compatibility; the queue renders its own panel. */
  hideSignalsPanel?: boolean;
}

export function TopPrioritiesSection({ data, refreshing }: TopPrioritiesSectionProps) {
  const inRouter = useInRouterContext();
  const navigate = useNavigate();

  if (!data) return null;

  const open = (route: string) => {
    if (!inRouter) {
      window.location.assign(route);
      return;
    }
    navigate(route);
  };

  return (
    <PriorityQueueCard
      data={data}
      title="Today's Priorities"
      refreshing={refreshing}
      onAskRev={(finding) => open(finding.investigation.route)}
      onInvestigate={(finding) => open(finding.investigation.route)}
    />
  );
}

export default TopPrioritiesSection;

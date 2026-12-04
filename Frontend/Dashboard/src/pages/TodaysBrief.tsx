import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCommandCenter } from "@/hooks/useCommandCenter";
import {
  BackgroundFailureNotice,
  CommandCenterPageGate,
} from "@/components/command-center/CommandCenterPageGate";
import { PageStatusControls } from "@/components/command-center/PageStatusControls";
import { OperationalBriefDocument } from "@/components/command-center/brief/OperationalBriefDocument";
import { resolveOperationalBrief } from "@/lib/operationalBriefModel";
import { pulse } from "@/components/command-center/tokens";

/**
 * Today's Brief — the Operational Brief document.
 *
 * Laid out as a written brief rather than a dashboard: a masthead that names
 * the window, an executive summary, the numbers behind it, what changed, the
 * evidence for each claim, the ranked work, and the continuity log. The reading
 * order is the design.
 *
 * Everything on the page comes from one `rev-command-center-v1` payload. The
 * document is a pure render over `resolveOperationalBrief`, which is where the
 * mapping from payload to sections lives — so what the page can and cannot say
 * is decided in one testable place, not scattered through JSX.
 */
export default function TodaysBrief() {
  return (
    <div data-page="todays-brief" className={pulse.page}>
      <CommandCenterPageGate skeletonLabel="Loading today's brief">
        {({ data, refreshing, refetch }) => (
          <BriefScreen data={data} refreshing={refreshing} refetch={refetch} />
        )}
      </CommandCenterPageGate>
    </div>
  );
}

function BriefScreen({
  data,
  refreshing,
  refetch,
}: {
  data: NonNullable<ReturnType<typeof useCommandCenter>["data"]>;
  refreshing: boolean;
  refetch: (force?: boolean) => void | Promise<unknown>;
}) {
  const { failure } = useCommandCenter();
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);

  const model = resolveOperationalBrief(data);

  /**
   * Share copies a link to this brief.
   *
   * It deliberately does not render a PDF or an image: the brief is live data,
   * and a frozen snapshot would be read later as if it were current. A link
   * always resolves to the newest payload.
   */
  const share = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      // Clipboard permission is not always granted; the button then does
      // nothing rather than claiming a share that did not happen.
      setCopied(false);
    }
  };

  return (
    <>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className={pulse.eyebrow}>
          {data.context?.store?.name ?? data.context?.store?.shop_domain ?? "No store connected"}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {copied ? (
            <span role="status" className="text-[11.5px] font-medium text-dc-success">
              Link copied
            </span>
          ) : null}
          <PageStatusControls
            data={data}
            refreshing={refreshing}
            onRefresh={() => void refetch(true)}
          />
        </div>
      </div>

      <BackgroundFailureNotice failure={failure} onRetry={() => void refetch(true)} />

      <OperationalBriefDocument
        model={model}
        onShare={() => void share()}
        onOpenRoute={(route) => navigate(route)}
      />
    </>
  );
}

import { Sheet, SheetTrigger } from "@/components/ui/sheet";
import type { Finding } from "./types";
import { FindingDetailsDrawer } from "./FindingDetailsDrawer";

/**
 * Wraps a queue row's `Inspect` trigger in the shared Sheet, so the design's
 * dense table can open the same evidence drawer the card layout uses without
 * duplicating the drawer's scroll-trap and escape handling.
 *
 * `SheetTrigger` clones its child and supplies `onClick`, so the caller keeps
 * control of the button's own styling.
 */
export function QueueInspectSheet({
  finding,
  rank,
  isPrimary,
  onInvestigate,
  children,
}: {
  finding: Finding;
  rank: number;
  isPrimary: boolean;
  onInvestigate: (route: string) => void;
  children: React.ReactNode;
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>{children}</SheetTrigger>
      <FindingDetailsDrawer
        finding={finding}
        rank={rank}
        isPrimary={isPrimary}
        onInvestigate={onInvestigate}
      />
    </Sheet>
  );
}

export default QueueInspectSheet;

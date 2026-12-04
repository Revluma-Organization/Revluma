import { useEffect, useState } from "react";
import { useThemeStore } from "@/store/themeStore";
import { InvestigationOverlay, InvestigationStatus } from "./RevInvestigationOverlay";

/**
 * DEV-only harness for the investigation takeover.
 *
 * Mounts the real overlay and status block at full-screen size so the visuals
 * can be inspected without a live call. Not routed outside localhost.
 */
export function InvestigationPreview() {
  const isDark = useThemeStore((s) => (s as unknown as { mode?: string }).mode === "dark");
  const [elapsed, setElapsed] = useState(2400);

  useEffect(() => {
    const timer = window.setInterval(() => setElapsed((value) => value + 250), 250);
    return () => window.clearInterval(timer);
  }, []);

  return (
    <div className="fixed inset-0 z-[160] flex flex-col bg-[#fbfaf8] text-[#0c0a1d]">
      <InvestigationOverlay active elapsedMs={elapsed} />
      <div className="flex items-center justify-between px-4 pt-4 sm:px-6">
        <div className="flex items-center gap-2 text-[0.92rem] font-semibold">
          Rev
          <span className="rounded-full border border-[#E8E6E1] px-2 py-0.5 text-[0.68rem] font-medium text-[#5b5872]">
            Voice
          </span>
        </div>
        <p className="m-0 text-[0.8rem] tabular-nums text-[#5b5872]">0:52 · 30 min left today</p>
      </div>
      <div className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center gap-7 px-6">
        <div
          className="h-[min(300px,64vw,40vh)] w-[min(300px,64vw,40vh)] rounded-full"
          style={{
            background:
              "radial-gradient(circle at 50% 50%, #f2f9ff 0%, #9fe0ff 8%, #3f86ef 22%, #163a8f 44%, #13357f 64%, #2f6fd0 82%, #8fd4ff 95%, transparent 96.5%)",
          }}
          aria-hidden="true"
        />
        <InvestigationStatus active elapsedMs={elapsed} />
      </div>
      <div className="flex items-end justify-center gap-6 px-6 pb-7 pt-4">
        {["Mute", "End", "Chat"].map((label) => (
          <span key={label} className="text-[0.72rem] text-[#5b5872]">
            {label}
          </span>
        ))}
      </div>
      <p className="sr-only">{isDark ? "dark" : "light"} preview</p>
    </div>
  );
}

export default InvestigationPreview;

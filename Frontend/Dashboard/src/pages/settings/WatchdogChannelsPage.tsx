import { BellRing } from "lucide-react";
import { WatchdogChannelsCard } from "@/components/watchdog/WatchdogChannelsCard";

interface WatchdogChannelsPageProps {
  title?: string;
  subtitle?: string;
  focusChannel?: "all" | "slack" | "email" | "whatsapp" | "webhook";
}

export function WatchdogChannelsPage({
  title = "Alert Channels & Webhooks",
  subtitle = "Configure Slack, Email, WhatsApp, and signed HTTPS webhook routing for live Watchdog alerts.",
  focusChannel = "all",
}: WatchdogChannelsPageProps) {
  return (
    <div className="w-full max-w-5xl space-y-6 pb-10">
      <div className="flex items-center gap-3 border-b border-border pb-5">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-accent/10 text-accent ring-1 ring-accent/25">
          <BellRing className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-t1">{title}</h1>
          <p className="mt-1 text-sm text-t3">{subtitle}</p>
        </div>
      </div>

      <WatchdogChannelsCard focusChannel={focusChannel} />
    </div>
  );
}

export default WatchdogChannelsPage;

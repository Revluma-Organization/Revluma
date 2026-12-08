import { Link } from "react-router-dom";
import { AlertTriangle, Clock, Sparkles } from "lucide-react";
import { bannerCopy, bannerToneFor, type SubscriptionSnapshot } from "@/lib/subscriptionState";

/**
 * The banner that explains the trial before it ends, and the read-only state
 * after it.
 *
 * Sits in the dashboard shell rather than on a settings page, because a
 * merchant who never opens settings is exactly the merchant who gets surprised.
 *
 * Returns nothing when there is nothing true to say: an active subscriber and a
 * merchant on day one of a trial should both see a clean page. A banner shown
 * when everything is fine is a banner people learn to ignore.
 */
export function SubscriptionBanner({ snapshot }: { snapshot: SubscriptionSnapshot | null | undefined }) {
  const tone = bannerToneFor(snapshot);
  if (!snapshot || tone === "none") return null;

  const copy = bannerCopy(snapshot);
  if (!copy.title) return null;

  const styles = {
    quiet: {
      Icon: Sparkles,
      wrap: "border-border bg-surface",
      icon: "text-muted-foreground",
      title: "text-foreground",
      detail: "text-muted-foreground",
    },
    warning: {
      Icon: Clock,
      wrap: "border-amber-500/30 bg-amber-500/10",
      icon: "text-amber-600 dark:text-amber-400",
      title: "text-amber-900 dark:text-amber-200",
      detail: "text-amber-800/80 dark:text-amber-200/70",
    },
    blocked: {
      Icon: AlertTriangle,
      wrap: "border-destructive/30 bg-destructive/10",
      icon: "text-destructive",
      title: "text-destructive",
      detail: "text-destructive/80",
    },
  }[tone];

  const { Icon } = styles;

  return (
    <div
      role={tone === "blocked" ? "alert" : "status"}
      className={`mb-4 flex flex-col gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between ${styles.wrap}`}
    >
      <div className="flex items-start gap-3">
        <Icon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${styles.icon}`} />
        <div className="min-w-0">
          <p className={`text-sm font-medium ${styles.title}`}>{copy.title}</p>
          <p className={`mt-0.5 text-sm ${styles.detail}`}>{copy.detail}</p>
        </div>
      </div>
      {copy.action ? (
        <Link
          to="/dashboard/settings/billing"
          className="shrink-0 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground transition-opacity hover:opacity-90"
        >
          {copy.action}
        </Link>
      ) : null}
    </div>
  );
}

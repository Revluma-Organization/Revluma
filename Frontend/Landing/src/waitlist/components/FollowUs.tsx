import type { CSSProperties } from "react";
import { SOCIAL, type SocialNetwork } from "@/social";
import { SocialIcon } from "@/components/social/SocialIcon";

/**
 * The last thing on the success screen: where to follow Revluma between now
 * and an email from us. X comes first and is featured, because that is where
 * major updates are announced. Each tile is one large, labelled link.
 */
const ORDER: readonly SocialNetwork[] = ["x", "linkedin", "tiktok", "instagram"];
const FEATURED: SocialNetwork = "x";

export function FollowUs() {
  return (
    <section className="wl-follow" aria-labelledby="wl-follow-title">
      <h3 id="wl-follow-title" className="wl-follow__title">
        Follow Revluma for daily updates
      </h3>
      <p className="wl-hint">See what we're building while you wait. Major announcements land on X first.</p>
      <ul className="wl-follow__list">
        {ORDER.map((network, i) => {
          const account = SOCIAL[network];
          const featured = network === FEATURED;
          return (
            <li key={network} className={featured ? "is-featured" : undefined} style={{ "--i": i } as CSSProperties}>
              <a className="wl-follow__tile" href={account.href} target="_blank" rel="noopener noreferrer" title={`${account.handle} on ${account.name}`}>
                <SocialIcon name={network} size={44} className="wl-follow__mark" />
                {featured ? (
                  <span className="wl-follow__text" aria-hidden="true">
                    <span className="wl-follow__name">Follow on {account.name}</span>
                    <span className="wl-follow__note">Major updates</span>
                  </span>
                ) : null}
                {/* The accessible name. On X it contains the visible words, so voice control matches. */}
                <span className="wl-sr">{featured ? `Follow on ${account.name} for Revluma's major updates` : account.label} (opens in a new tab)</span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

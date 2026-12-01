/**
 * Revluma's social accounts, in one place. The site footer and the waitlist's
 * "follow along" block both read from here, so a handle only changes once.
 *
 * Kept free of other landing content so the /waitlist bundle stays small.
 */
export const SOCIAL = {
  x: { name: "X", handle: "@RevlumaAI", label: "Revluma on X", href: "https://x.com/RevlumaAI" },
  tiktok: { name: "TikTok", handle: "@revlumaai", label: "Revluma on TikTok", href: "https://www.tiktok.com/@revlumaai" },
  youtube: { name: "YouTube", handle: "@revluma", label: "Revluma on YouTube", href: "https://youtube.com/@revluma" },
  instagram: { name: "Instagram", handle: "@revluma.ai", label: "Revluma on Instagram", href: "https://instagram.com/revluma.ai" },
  // There is no company page yet: this is the founder's own profile, and it is
  // labelled as such wherever it appears.
  linkedin: {
    name: "LinkedIn",
    handle: "Splendor Benjamin",
    label: "Splendor Benjamin, Revluma's founder, on LinkedIn",
    href: "https://www.linkedin.com/in/splendor-benjamin-6b2497377",
  },
} as const;

export type SocialNetwork = keyof typeof SOCIAL;

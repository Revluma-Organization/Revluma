// Landing page copy and links, kept in one place so every claim can be
// reviewed against the product. Rules (approved blueprint v1):
//  - Shopify only; describe the MVP as it exists today.
//  - No invented metrics, testimonials, logos, or setup-time claims.
//  - Revluma reads merchant-authorised data; it does not change the store.

import { SOCIAL } from "./social";

export const SIGN_IN_URL = "/auth/login";
export const SIGN_UP_URL = "/auth/signup";

export const NAV_LINKS = [
  { label: "Free Scan", href: "#live-scan" },
  { label: "Platform", href: "#platform" },
  { label: "How It Works", href: "#how-it-works" },
  { label: "FAQ", href: "#faq" },
] as const;

export const CTA = {
  primary: { label: "Scan Your Store Free", href: "#live-scan" },
  primaryShort: { label: "Connect Shopify", href: SIGN_UP_URL },
  secondary: { label: "Start Free Trial", href: SIGN_UP_URL },
  scan: { label: "Run Free 20s Scan", href: "/scan" },
} as const;

export const SCANNER = {
  eyebrow: "20-Second Storefront Leak Scanner",
  headline: {
    lead: "Test your storefront before",
    accent: "you connect a single token.",
  },
  description:
    "Enter any public Shopify domain. We audit live cart AJAX flow, dead product links, leftover app scripts, mobile speed, express wallets, and AI readiness right now.",
  cta: "Scan Store Free",
  sampleButton: "Run sample store audit",
} as const;

export const HERO = {
  headline: {
    lead: ["Know where", "your store is"],
    accent: "losing revenue.",
  },
  subline: "Understand why. Know what deserves attention.",
  body: "Revluma investigates your Shopify store data to uncover potential revenue leaks, explain the evidence behind them, and help you decide what to address first.",
  // The data hub under the CTAs: what Revluma reads from Shopify. Only data the
  // store sync actually reads (Backend/src/services/shopifySync.js), and no
  // other integrations: Revluma is Shopify only.
  sources: {
    label: "Revluma reads your Shopify orders, products, customers, refunds and abandoned checkouts.",
    items: ["Shopify", "Orders", "Products", "Customers", "Refunds", "Abandoned checkouts"],
  },
} as const;

// Features ("What Revluma does"): four capabilities framed as the merchant
// problems they address. Revluma is read-only: it detects, investigates,
// prioritises and recommends; it never changes the store, runs campaigns or
// promises recovered revenue. The product visuals are labelled samples built
// from the app's own Command Center and Rev Intelligence patterns, with no
// money figures.
export const FEATURES = {
  eyebrow: "What Revluma does",
  headline: {
    lead: "Everything affecting your revenue.",
    accent: "Finally, understood.",
  },
  description:
    "Your store generates signals every day. Revluma connects the dots, uncovers what's going wrong, and shows you where to focus before more opportunities slip away.",
  items: [
    {
      id: "detect",
      step: "Detect",
      title: "Catch revenue problems before they become bigger losses.",
      body: "Revluma examines your store's operational and commerce data to surface unusual patterns, missed opportunities, and potential revenue leaks that deserve your attention.",
    },
    {
      id: "investigate",
      step: "Investigate",
      title: "Don't just see what's wrong. Understand why.",
      body: "Revluma investigates underlying evidence, connects related signals, and explains the factors that might be contributing to a business problem.",
    },
    {
      id: "prioritize",
      step: "Prioritize",
      title: "Know what deserves your attention first.",
      body: "Not every problem has the same impact. Revluma evaluates identified issues against their potential business impact, urgency, and available evidence so you can focus on what matters most.",
    },
    {
      id: "advise",
      step: "Advise & Monitor",
      title: "Turn business insights into measurable next steps.",
      body: "Revluma recommends verified actions based on its findings, previews every change before publish, and monitors store signals to verify whether things improve.",
      note: "Preview first. Approve 1-click fixes with instant rollback.",
    },
  ],
} as const;

// Section 4: how it works (three steps). Revluma reads store data and explains
// it; the merchant decides. No setup-time, automation or recovery claims.
export const HOW_IT_WORKS = {
  eyebrow: "Understand your store in three steps",
  headline: { lead: "From raw store data", accent: "to clear business intelligence." },
  description:
    "No complex workflows. No manual data analysis. Connect your Shopify store, let Revluma investigate the evidence, and understand what deserves your attention.",
  steps: [
    {
      id: "connect",
      label: "Connect your store",
      title: "Bring your Shopify data into Revluma.",
      body: "Securely connect your Shopify store and authorize access to the data Revluma needs. Your store information becomes the foundation for understanding your business.",
    },
    {
      id: "analyze",
      label: "Revluma analyzes your business",
      title: "Discover what's happening beneath the surface.",
      body: "Revluma organizes and analyzes your available store data, verifies evidence, detects meaningful patterns and investigates potential revenue leaks, purchasing problems and operational issues.",
    },
    {
      id: "understand",
      label: "Understand what matters. Know what to do next.",
      title: "Turn business intelligence into informed decisions.",
      body: "Revluma prioritizes the issues that deserve your attention, explains why they matter, presents supporting evidence and recommends practical next steps to help you make better business decisions.",
    },
  ],
} as const;

// Section 6: Meet Rev, the intelligence interface. One worked interaction
// from a sample store (clearly labelled as demonstration data). The numbers
// are internally consistent:
//   sales   18,420 vs 21,960 -> -16.1% ; orders 236 vs 281 -> -16.0%
//   AOV     78.05 vs 78.15 (unchanged). No money is shown on the page.
//   mobile  130 of 340 checkouts completed (38.2%) vs 167 of 345 (48.4%)
//   desktop 106 of 172 (61.6%) vs 114 of 185 (61.6%)
//   37 of the 45 fewer orders are mobile; daily mobile rates average 38.2%.
// Rev reads data and recommends; it never changes the store.
export const MEET_REV = {
  eyebrow: "Meet Rev",
  headline: { lead: "Don't just look at the numbers.", accent: "Understand what they mean." },
  description:
    "This is Rev Intelligence, the same chat merchants use inside Revluma. Ask about your store and follow the conversation: what happened, how Rev knows, what might explain it and what to do next.",
  sampleLabel: "Sample store · demonstration data",
  inputPlaceholder: "Ask Rev anything...",
  footer: "Rev Intelligence · Powered by your store data · Responses grounded in evidence",
  hint: "Tap a follow-up to continue",
  checks: [
    { label: "Orders", status: "completed" },
    { label: "Checkouts", status: "completed" },
    { label: "Products and inventory", status: "completed" },
    { label: "Traffic", status: "unavailable", note: "not connected" },
  ],
  sources: [
    { n: 1, label: "Orders", detail: "517 orders · last 2 weeks" },
    { n: 2, label: "Checkouts", detail: "1,042 checkouts · last 2 weeks" },
  ],
  // One exchange per step, in the real Rev answer layout. Each reply does one job.
  turns: {
    ask: {
      user: "Why did my sales drop last week?",
      working: "Checking orders, checkouts and products…",
      summary: "Sales fell 16.1% last week because fewer mobile checkouts were completed, starting on Wednesday.",
      kpis: [
        { label: "Sales", value: "−16.1%", note: "vs the week before", tone: "down" },
        { label: "Orders", value: "236", note: "down from 281", tone: "down" },
        { label: "Mobile checkout completion", value: "38.2%", note: "down from 48.4%", tone: "down" },
        { label: "Average order value", value: "Unchanged", note: "same basket size", tone: "flat" },
      ],
      chart: {
        title: "Mobile checkout completion by day",
        caption: "Last week. Dashed line: the week before (48.4%).",
        baseline: 48.4,
        days: [
          { day: "Mon", value: 48.6 },
          { day: "Tue", value: 48.1 },
          { day: "Wed", value: 34.9 },
          { day: "Thu", value: 33.8 },
          { day: "Fri", value: 34.2 },
          { day: "Sat", value: 33.5 },
          { day: "Sun", value: 34.3 },
        ],
        callout: "Drop starts Wednesday",
      },
      takeaway: "Shoppers still reached checkout on their phones, but fewer finished. That points to the mobile checkout itself, not demand.",
      followUp: "How do you know?",
    },
    verify: {
      user: "How do you know?",
      working: "Comparing last week with the week before…",
      lead: "Here's what your store records show.",
      facts: [
        { text: "Orders: 236, down from 281. Average order value unchanged.", cite: 1 },
        { text: "Mobile checkout completion: 38.2%, down from 48.4%, while mobile checkouts started held steady (345 → 340).", cite: 2 },
        { text: "Desktop checkout completion was unchanged at 61.6%.", cite: 2 },
        { text: "Mobile accounts for 37 of the 45 fewer orders.", cite: 1 },
      ],
      split: {
        title: "Where the 45 fewer orders came from",
        parts: [
          { label: "Mobile", value: 37 },
          { label: "Desktop", value: 8 },
        ],
      },
      ruledOut: [
        { label: "Basket size", text: "Average order value is unchanged." },
        { label: "Desktop", text: "Completion held at 61.6%." },
        { label: "Shoppers reaching checkout", text: "Mobile checkouts started held steady." },
      ],
      period: "Based on recorded store data for last week.",
      followUp: "What could be causing it?",
    },
    interpret: {
      user: "What could be causing it?",
      working: "Reviewing what the evidence can and can't show…",
      lead: "I can't confirm the cause from your store data, so here are possibilities to check, and what I can't see.",
      hypotheses: ["A theme, app or payment change to mobile checkout on Wednesday", "A payment method failing on phones"],
      tests: ["Check your theme and app history for anything published on Wednesday.", "Compare payment methods used on phones before and after Wednesday."],
      unknowns: ["Theme, app and checkout-setting changes aren't visible to Revluma", "Traffic isn't connected, so mobile visits can't be checked"],
      ladder: [
        { level: "Verified", text: "Mobile checkout completion fell from Wednesday" },
        { level: "Not verified", text: "Why it fell" },
        { level: "Not visible", text: "Theme changes and mobile traffic" },
      ],
      followUp: "What should I do?",
    },
    recommend: {
      user: "What should I do?",
      working: "Preparing next steps…",
      lead: "Start with the mobile checkout itself.",
      recommendations: [
        {
          when: "Start here",
          label: "Place a test order on a phone",
          why: "The drop is limited to mobile checkout.",
          measure: "mobile completion returns toward 48%.",
        },
        { when: "Next", label: "Review what changed on Wednesday", why: "Theme publishes, new apps and payment settings." },
        { when: "When you can", label: "Connect your analytics", why: "So Rev can check mobile traffic too." },
      ],
      note: "Recommendations only. Nothing was changed or sent.",
      closing: "After you make a change, I'll keep tracking mobile checkout completion on each sync so you can see whether it moves back toward 48%.",
      followUp: "Start over",
    },
  },
} as const;

// Instant Access & 20-Second Storefront Audit (replaces legacy /waitlist
// intake): merchants and Shopify agencies can scan any public storefront right
// away without an account or install Revluma directly on Shopify Admin.
export const FOUNDING = {
  eyebrow: "Instant Access · Free Storefront Audit",
  headline: { lead: "Audit your Shopify store in 20s,", accent: "connect directly on Shopify." },
  description:
    "Skip waitlists and intake forms. Run a live Store Leak Card with zero login, or connect your Shopify Admin for fast-pass store telemetry, checkout Watchdog alerts, and preview-first fixes.",
  cta: "Run Free 20s Scan",
  installCta: "Connect Shopify App",
  ctaNote: "For Shopify stores and agencies. Zero login for the 20s scan. 7-day free trial when connecting your store.",
  steps: [
    { title: "Run free 20s scan", body: "Enter your storefront domain to test live cart AJAX routes, dead links, leftover app scripts, and express wallets." },
    { title: "Connect directly on Shopify", body: "Approve Shopify authorization once. Fast-pass core sync loads orders, products, policies, and promo nodes right away." },
    { title: "Fix with preview and rollback", body: "Watch checkout alerts via Web Pixel, review exact before/after diffs, apply 1-click fixes, and roll back anytime." },
  ],
  pass: {
    label: "Instant Store Pass",
    program: "Direct access open",
    fields: [
      { label: "Store", value: "your-store.myshopify.com" },
      { label: "Status", value: "Live now, no waitlist" },
    ],
  },
  offer: {
    title: "What activates right away",
    items: [
      { id: "access", title: "Shareable Store Leak Card", body: "Persistent /scan/id links built for founders and Shopify agencies." },
      { id: "team", title: "Fast-pass store sync", body: "Orders, products, promo codes, and checkout pixel telemetry start immediately." },
      { id: "shape", title: "Preview-first 1-click fixes", body: "Inspect exact diffs for redirects, product copy, and promo pauses with rollback." },
    ],
  },
  ask: {
    title: "What you need to start",
    items: ["Any public Shopify storefront URL for the 20s scan", "Shopify Admin access for direct OAuth connection", "No credit card required for your 7-day trial"],
  },
} as const;

// Section 11: FAQ. Answers describe the product as it is today:
//  - Shopify only; zero-login public /scan + self-serve Shopify OAuth.
//  - Synced data: orders, refunds, customers, products, inventory, locations,
//    abandoned checkouts, policies, navigation, and Web Pixel checkout events.
//  - Rev's claim grades (rev-claim-v1): verified_fact, calculated_observation,
//    hypothesis, unknown. Missing values are never treated as zero.
export const FAQ = {
  eyebrow: "FAQ",
  headline: { lead: "Questions worth asking", accent: "before you connect." },
  description: "Straight answers about the 20-second Store Leak Scan, what Revluma reads in Shopify, and how fixes preview before publishing.",
  aside: {
    title: "Ready to test your storefront?",
    body: "Run a free 20-second Store Leak Scan with zero login, or install directly on Shopify with a 7-day free trial.",
  },
  items: [
    {
      id: "what",
      q: "What exactly is Revluma?",
      a: [
        "Revluma is store intelligence for Shopify. It reads your store's data, investigates potential revenue leaks, explains the evidence behind each one, and helps you decide what to address first.",
        "Rev is how you work with it: ask a question about your store in plain language and Rev shows what happened, how it knows, and what to look at next.",
      ],
    },
    {
      id: "who",
      q: "Who is Revluma built for?",
      a: [
        "Shopify merchants and agencies who want to understand what is affecting conversion and margin without digging through reports themselves: founders, operators, and small teams who need verified answers fast.",
      ],
    },
    {
      id: "shopify",
      q: "Does Revluma work with Shopify?",
      a: [
        "Yes. Revluma is built for Shopify and works with Shopify stores only. You connect your store through Shopify's own authorization screen, which lists exactly what access is being requested before you approve it.",
      ],
    },
    {
      id: "data",
      q: "What Shopify data can it access?",
      a: [
        "Only the data you authorize. Revluma syncs the following store records along with store policies, navigation, and checkout Web Pixel events:",
        "If any scope is unavailable, Revluma still reports from the evidence you authorized and clearly notes what could not be checked.",
      ],
      data: ["Orders", "Refunds", "Customers", "Products", "Inventory", "Locations", "Abandoned checkouts"],
    },
    {
      id: "changes",
      q: "Does Revluma make changes to my store?",
      a: [
        "Only when you explicitly approve a preview. Revluma reads your store first, shows an exact before-and-after diff with drift checks, lets you apply safe 1-click fixes (such as broken-link redirects, product copy upgrades, or pausing leaking discount codes), and stores an instant rollback snapshot for every change.",
      ],
    },
    {
      id: "investigate",
      q: "How does Rev investigate potential revenue leaks?",
      a: [
        "When you ask a question, Rev plans an investigation, retrieves the relevant evidence from your store records, checks its quality and runs the calculations.",
        "It then explains what happened, cites the source and period behind each statement, sets out what might explain it, and recommends practical next steps, with what to watch to see whether things improve.",
      ],
    },
    {
      id: "facts",
      q: "How does Revluma distinguish facts from assumptions?",
      a: ["Every statement Rev makes is classified before you see it, and an answer that doesn't follow these rules is rejected rather than shown."],
      grades: [
        { label: "Verified fact", tone: "verified", body: "Taken directly from your store records." },
        { label: "Calculated", tone: "verified", body: "Derived from those records, such as a rate or a change between periods." },
        { label: "Hypothesis", tone: "partial", body: "A possible explanation the data doesn't confirm. Never presented as fact." },
        { label: "Unknown", tone: "unknown", body: "Something the available data can't answer. Rev says so instead of guessing." },
      ],
    },
    {
      id: "unavailable",
      q: "What happens when some data is unavailable?",
      a: [
        "Rev tells you. It shows which data was missing, partial or not yet synced and how that limits the answer, instead of filling the gap with an estimate. A missing value is never treated as zero.",
        "If one source fails, Rev still answers from the evidence it has and marks what it couldn't check. Where authorizing more data would help, it points that out.",
      ],
    },
    {
      id: "availability",
      q: "Is Revluma open to every Shopify store today?",
      a: [
        "Yes. Anyone can run a free 20-second Store Leak Scan with zero login, and any Shopify merchant can connect Revluma directly with a 7-day free trial. Fast-pass core sync runs right after connection.",
      ],
    },
    {
      id: "founding",
      q: "How do shareable Store Leak Cards and direct connections work?",
      a: [
        "Every 20-second storefront scan generates a timestamped Store Leak Card URL you can copy and share with founders or clients. From any scan result, click Connect Shopify App to link your store and calculate dollar and COGS margin impact.",
      ],
      cta: true,
    },
  ],
} as const;

// Pricing: the plans, prices and feature lists exactly as approved by the
// founder (2026-11-25). Yearly billing is 20% off the monthly price, rounded
// down to the dollar ($19 -> $15, $29 -> $23). Starter and Premium start at
// the real sign-up page; Starter and Premium include the backend's 7-day
// trial, which starts without payment details (subscriptionController
// startTrial). Enterprise goes to the team by email.
export const PRICING = {
  eyebrow: "Pricing",
  headline: { lead: "Simple, transparent", accent: "pricing." },
  description: "Every plan is built for Shopify and grounded in your store's evidence.",
  billing: {
    monthly: "Monthly",
    yearly: "Yearly",
    save: "Save 20%",
    monthlyNote: "Billed monthly",
  },
  plans: [
    {
      id: "starter",
      name: "Starter",
      price: { monthly: 19, yearly: 15 },
      description: "For merchants getting started with operational intelligence.",
      features: [
        "1 Shopify store",
        "Core store intelligence",
        "Automated signal monitoring",
        "Ranked Top Priorities",
        "Evidence and reasoning",
        "Essential Rev Intelligence access",
        "Basic historical findings",
        "Standard support",
      ],
      cta: { label: "Start free trial", kind: "signup" },
    },
    {
      id: "premium",
      name: "Premium",
      badge: "Recommended",
      price: { monthly: 29, yearly: 23 },
      description: "For growing merchants who want deeper intelligence.",
      includes: "Everything in Starter, plus:",
      features: [
        "Deeper business investigations",
        "Higher Rev Intelligence allowance",
        "More extensive historical analysis",
        "Advanced findings and prioritisation",
        "More detailed evidence exploration",
        "Advanced business performance insights",
        "Priority support",
      ],
      cta: { label: "Start free trial", kind: "signup" },
    },
    {
      id: "enterprise",
      name: "Enterprise",
      customPrice: "Custom pricing",
      priceNote: "Tailored to your business",
      description: "For established businesses with complex requirements.",
      features: [
        "Custom intelligence allowances",
        "Multi-store capabilities",
        "Multiple team members",
        "Advanced access and permissions",
        "Dedicated onboarding",
        "Custom reporting requirements",
        "Dedicated account support",
        "Custom commercial agreements",
      ],
      cta: { label: "Contact our team", kind: "contact" },
    },
  ],
  contactHref: "mailto:hello@getrevluma.com?subject=Revluma%20Enterprise",
  trial: "Starter and Premium include a 7-day free trial. No credit card required.",
} as const;

// Proof: what Revluma found on a real pilot store, measured before and after.
//
// Every figure below comes from the leak program's own reports in this repo,
// and each one is reproducible with a read-only SQL probe:
//   docs/mvp-execution/leak-program/GROUND-TRUTH-REGISTER.md      (16 leaks present)
//   docs/mvp-execution/implementation/LEAK-PHASE-0-REPORT.md      (3 of 16 detected, 1.09 low)
//   docs/mvp-execution/implementation/LEAK-PHASE-4-REPORT.md      (16 of 16 detected, 9 of 9 correct)
//   docs/mvp-execution/STRATEGY-MEMO-2026-12.md                   (the "before" baseline)
//
// Rules this block must keep, because it is the page's only evidence:
//  - The store is described, never named. Aggregates only: no domain, no
//    merchant name, no store id. The docs set the same rule for themselves.
//  - "Detected" means the finding was open on that store with the probe's own
//    figures. It does not mean the merchant actioned it, and nothing here
//    claims recovered revenue. Revluma surfaces leaks; it does not fix them.
//  - Precision is stated as "correct", because that is what the register
//    grades: findings re-derived against independent SQL, not merchant opinion.
//  - No percent-improvement arithmetic: "3 of 16" and "16 of 16" are the
//    measured counts, and the reader can do that sum.
export const PROOF = {
  eyebrow: "Proven on a real store",
  headline: { lead: "A real store, audited", accent: "before and after." },
  description:
    "We audited a Shopify bookstore in our pilot program against 16 revenue leaks we could prove independently, in plain SQL, before writing a single detector. Then we built the detectors and ran the same audit again.",
  store: {
    label: "Pilot store",
    detail: "Shopify bookstore · 1,027 active products · 28 reported days",
  },
  metrics: [
    {
      id: "detected",
      label: "Leaks found by Revluma",
      before: "3 of 16",
      after: "16 of 16",
      note: "Sixteen leaks proven present from the store's own rows. The first pass found three; the detectors that shipped after found the rest.",
    },
    {
      id: "precision",
      label: "Findings re-checked and correct",
      before: "3 of 3",
      after: "9 of 9",
      note: "Every finding was re-derived against independent SQL before it counted. No false positives in either run.",
    },
    {
      id: "money",
      label: "Difference between reported and actual amounts",
      before: "0",
      after: "0",
      note: "Where a leak carried a money figure, it matched the probe to the cent. Where the sample was too small to price, Revluma printed no number.",
    },
  ],
  // The specific leaks, in the store's own numbers. These are counts and rates
  // from the ground-truth register, not estimates.
  examples: [
    {
      id: "abandoned",
      leak: "Abandoned checkouts",
      measured: "45 in 90 days, all with a known customer, none recovered",
      worth: "Contactable cart value, published as an upper bound in the method, never as a loss",
    },
    {
      id: "conversion",
      leak: "Store conversion",
      measured: "5,063 sessions, 5 orders: 0.099%",
      worth: "No money figure claimed: the cause still had to be found",
    },
    {
      id: "search",
      leak: "Search traffic",
      measured: "1,657 sessions, 2 carts, 0 orders",
      worth: "No money figure claimed: 0.12% cart rate against 2.97% for the rest of the store",
    },
    {
      id: "policy",
      leak: "Refund policy",
      measured: "61% of active variants are digital; the policy never mentions digital goods",
      worth: "No money figure claimed: a support and chargeback risk, not a measured loss",
    },
  ],
  // Provenance is part of the proof: a merchant can check the method, and a
  // future reader can see exactly which run these numbers came from.
  provenance: {
    label: "How this was measured",
    lines: [
      "16 leaks verified in the store's own database with plain SQL that only reads, independent of the detectors being graded",
      "Replayed before and after the detector release on 2026-12-05",
      "Aggregates only. The merchant's identity, domain and customer data are never published",
    ],
  },
  cta: { label: "Run the free 20-second scan", href: "/scan" },
} as const;

// Final CTA: closes the page by echoing the hero's promise. No user counts,
// recovery claims or cancellation promises. The primary action is the same
// free trial as Pricing (real sign-up page; the backend's 7-day trial starts
// without payment details); the secondary opens the Founding Merchants
// waitlist like the other "apply" CTAs.
export const FINAL_CTA = {
  headline: { lead: "Stop guessing.", accent: "Start fixing store leaks." },
  description: "Run your free storefront scan or connect your Shopify store in seconds. Verify every finding in your data, preview 1-click fixes, and roll back anytime.",
  primary: "Start free trial",
  secondary: "Run free 20s scan",
  notes: ["7-day free trial", "No credit card required"],
} as const;

// Footer. Every link points at something that exists: homepage sections, the
// real sign-up / sign-in pages, the Founding Merchants waitlist, the contact
// inbox already used for Enterprise, and the two real legal pages (the other
// files under /pages are copies of the Terms page, so they are not linked).
// Social: the official Revluma accounts.
export const FOOTER = {
  tagline: "Store intelligence for Shopify. Rev shows what happened in your store, how it knows, and what to look at next.",
  columns: [
    {
      title: "Product",
      links: [
        { label: "Platform", href: "#platform" },
        { label: "How it works", href: "#how-it-works" },
        { label: "Meet Rev", href: "#meet-rev" },
        { label: "Pricing", href: "#pricing" },
        { label: "Updates", href: "/updates" },
      ],
    },
    {
      title: "Get started",
      links: [
        { label: "Start free trial", to: "signUp" },
        { label: "Sign in", to: "signIn" },
        { label: "Free 20s Store Scan", to: "join" },
      ],
    },
    {
      title: "Support",
      links: [
        { label: "FAQ", href: "#faq" },
        { label: "Contact us", href: "mailto:hello@getrevluma.com" },
      ],
    },
    {
      title: "Legal",
      links: [
        { label: "Privacy Policy", href: "/pages/privacyPolicy" },
        { label: "Terms of Service", href: "/pages/termsOfService" },
      ],
    },
  ],
  social: (["x", "tiktok", "youtube", "instagram"] as const).map((icon) => ({ icon, label: SOCIAL[icon].label, href: SOCIAL[icon].href })),
  // The scene's watching eye (Rev's orb as the iris) sits in the sky and looks
  // at one part of the store at a time. Positions are fractions of the image;
  // each label is Shopify data Revluma actually reads.
  watch: {
    eye: { x: 0.5, y: 0.2 },
    targets: [
      { x: 0.128, y: 0.72, label: "Checkouts" },
      { x: 0.434, y: 0.76, label: "Inventory" },
      { x: 0.588, y: 0.83, label: "Orders" },
      { x: 0.76, y: 0.82, label: "Customers" },
      { x: 0.855, y: 0.74, label: "Products" },
      { x: 0.912, y: 0.82, label: "Refunds" },
    ],
  },
} as const;

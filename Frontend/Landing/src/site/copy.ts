// Homepage copy for the 2026-12 rebuild ("evidence ledger").
//
// House rules, enforced by tests:
//  - No em-dashes anywhere on the page.
//  - Shopify only. No invented metrics, logos, testimonials or setup-time claims.
//  - Every figure on the page is either labelled sample data or comes from
//    the pilot-store proof in ../content.ts (PROOF), which documents its sources.
//  - Changes to a store only happen after the merchant approves a preview.

import { PROOF, PRICING, FAQ, SIGN_IN_URL, SIGN_UP_URL } from "../content";

export { PROOF, PRICING, FAQ, SIGN_IN_URL, SIGN_UP_URL };

export const NAV = [
  { label: "How it works", href: "#how-it-works" },
  { label: "Rev", href: "#meet-rev" },
  { label: "Proof", href: "#proof" },
  { label: "Pricing", href: "#pricing" },
  { label: "FAQ", href: "#faq" },
] as const;

export const HERO = {
  eyebrow: "Revenue-leak intelligence for Shopify",
  title: { lead: "Your store is losing revenue", accent: "somewhere. Find out where." },
  body: "Revluma investigates your Shopify data, shows the evidence behind every leak it finds, and tells you what to fix first. Nothing changes in your store until you approve it.",
  scan: {
    label: "Your store's domain",
    placeholder: "yourstore.com",
    cta: "Run free scan",
    note: ["20 seconds", "No login", "Nothing to install"],
  },
  secondary: { label: "Or connect Shopify for the full audit", href: SIGN_UP_URL },
} as const;

// The hero's ledger shows the pilot store's real findings (PROOF.examples),
// graded the way Rev grades them. Aggregates only; the store is never named.
export const LEDGER = {
  title: "Leak report",
  store: "Pilot store · Shopify bookstore",
  provenance: "Real pilot findings · aggregates only",
  rows: [
    {
      id: "abandoned",
      area: "Checkout",
      finding: "Abandoned checkouts, none recovered",
      figure: "45",
      unit: "in 90 days",
      grade: "verified",
    },
    {
      id: "search",
      area: "Search",
      finding: "Orders from on-site search visitors",
      figure: "0",
      unit: "from 1,657 sessions",
      grade: "verified",
    },
    {
      id: "conversion",
      area: "Conversion",
      finding: "Store conversion rate",
      figure: "0.099%",
      unit: "5 orders · 5,063 sessions",
      grade: "calculated",
    },
    {
      id: "policy",
      area: "Policy",
      finding: "Refund policy never mentions digital goods",
      figure: "61%",
      unit: "of active variants are digital",
      grade: "verified",
    },
  ],
  summary: { found: "16 of 16", foundLabel: "proven leaks found", correct: "9 of 9", correctLabel: "findings correct" },
} as const;

export const SOURCES = {
  label: "Reads what you authorize in Shopify",
  items: ["Orders", "Products", "Customers", "Refunds", "Abandoned checkouts", "Inventory", "Checkout events"],
} as const;

export const WHY = {
  index: "01",
  eyebrow: "The gap",
  title: { lead: "Dashboards tell you what happened.", accent: "Revluma tells you why." },
  body: "Shopify shows you a number went down. It can't tell you which customers, which checkout step or which day it started. That investigation is usually an afternoon in spreadsheets, so it never happens.",
  before: {
    label: "What your dashboard shows",
    metric: "Orders, last week",
    value: "236",
    delta: "down 16% on the week before",
    caption: "Something changed. You don't know what.",
  },
  after: {
    label: "What Revluma tells you",
    summary: "Mobile checkout completion fell from 48.4% to 38.2%, starting Wednesday. Desktop held at 61.6%.",
    lines: [
      { grade: "verified", text: "37 of the 45 lost orders were on phones" },
      { grade: "calculated", text: "Average order value unchanged, so it isn't demand" },
      { grade: "hypothesis", text: "A theme or payment change on Wednesday" },
    ],
    next: "Next step: place a test order on a phone.",
  },
  sample: "Sample store · demonstration data",
} as const;

export const LOOP = {
  index: "02",
  eyebrow: "How it works",
  title: { lead: "From signal to fix,", accent: "with the evidence attached." },
  steps: [
    {
      id: "detect",
      label: "Detect",
      title: "Watches every sync for revenue that's slipping.",
      body: "Revluma checks your orders, checkouts, products and refunds for unusual patterns, then raises a signal with the numbers behind it.",
    },
    {
      id: "investigate",
      label: "Investigate",
      title: "Explains why, and says what it can't see.",
      body: "Each finding cites its source and period. Facts, calculations, hypotheses and unknowns are labelled, so you never mistake a guess for a fact.",
    },
    {
      id: "prioritize",
      label: "Prioritize",
      title: "Ranks what deserves your attention first.",
      body: "Findings are ordered by likely impact, urgency and strength of evidence. Your Command Center opens on the one that matters most.",
    },
    {
      id: "fix",
      label: "Fix and verify",
      title: "Previews the fix, then checks it worked.",
      body: "Approve a suggested change after seeing the exact before and after. Roll it back any time. Revluma keeps measuring to show whether things improved.",
    },
  ],
} as const;

export const REV = {
  index: "03",
  eyebrow: "Meet Rev",
  title: { lead: "Ask about your store.", accent: "Get an answer you can check." },
  body: "Rev is the analyst inside Revluma. Ask in plain language and follow the investigation: what happened, how Rev knows, what might explain it and what to do next. Try it below.",
} as const;

export const GRADES = {
  index: "04",
  eyebrow: "Evidence grades",
  title: { lead: "Every sentence is graded", accent: "before you read it." },
  body: "AI that sounds confident is easy. Rev labels each statement by how it knows, and an answer that breaks these rules is rejected rather than shown.",
  items: [
    { id: "verified", label: "Verified", body: "Taken directly from your store records.", example: "236 orders last week, down from 281." },
    { id: "calculated", label: "Calculated", body: "Derived from those records, like a rate or a change.", example: "Mobile completion fell 10.2 points." },
    { id: "hypothesis", label: "Hypothesis", body: "A possible explanation the data doesn't confirm.", example: "A payment method may be failing on phones." },
    { id: "unknown", label: "Unknown", body: "Something your data can't answer. Rev says so.", example: "Theme changes aren't visible to Revluma." },
  ],
} as const;

export const SAFETY = {
  index: "06",
  eyebrow: "You stay in control",
  title: { lead: "Nothing changes", accent: "without your yes." },
  body: "When Revluma suggests a fix it can apply, you see exactly what will change first. You approve it, and you can undo it.",
  diff: {
    file: "Redirect · /products/summer-linen-dress",
    before: "404 Not found · 212 visits in 30 days",
    after: "301 → /collections/summer-linen",
    note: "Sample fix · demonstration data",
  },
  points: [
    { title: "Preview first", body: "Every change shows an exact before and after." },
    { title: "Approve each one", body: "Nothing is published until you say so." },
    { title: "Roll back any time", body: "One click restores what was there before." },
  ],
} as const;

export const FINAL = {
  title: { lead: "Find your first leak", accent: "in the next 20 seconds." },
  body: "Scan your storefront free, no login needed. Connect Shopify when you want the full audit, with a 7-day trial and no credit card.",
} as const;

export const FOOTER = {
  tagline: "Revenue-leak intelligence for Shopify. Rev shows what happened in your store, how it knows, and what to fix first.",
  columns: [
    {
      title: "Product",
      links: [
        { label: "How it works", href: "#how-it-works" },
        { label: "Meet Rev", href: "#meet-rev" },
        { label: "Free store scan", href: "/scan" },
        { label: "Pricing", href: "#pricing" },
        { label: "Updates", href: "/updates" },
      ],
    },
    {
      title: "Account",
      links: [
        { label: "Start free trial", href: SIGN_UP_URL },
        { label: "Sign in", href: SIGN_IN_URL },
      ],
    },
    {
      title: "Company",
      links: [
        { label: "FAQ", href: "#faq" },
        { label: "Contact", href: "mailto:hello@getrevluma.com" },
        { label: "Privacy Policy", href: "/pages/privacyPolicy" },
        { label: "Terms of Service", href: "/pages/termsOfService" },
      ],
    },
  ],
} as const;

export type Grade = "verified" | "calculated" | "hypothesis" | "unknown";

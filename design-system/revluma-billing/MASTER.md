# Revluma Billing — design master

Source: `.agents/skills/ui-ux-pro-max` plus a live inspection of ChatGPT's own
Billing panel (Settings → Billing on chatgpt.com, web, Sept 2026).

## The reference, stated precisely

ChatGPT's Billing panel is **one surface with four regions**, not four tabs:

1. **Plan card** — what you're on, what it costs, when it renews, and the one
   action that matters. On an active plan the only control is **Cancel plan**.
   On a cancelled plan it flips to **Renew <plan>** plus a sentence — "You'll
   continue to have access to ChatGPT Plus until Sep 7, 2026." There is **no
   tier picker inside the billing panel**; changing plans is a separate route.
2. **Transaction history** — a list, newest first.
3. **Billing information** — name, address, Tax ID/VAT. Editable in place;
   changes apply to *future* invoices only.
4. **Payment methods** — cards with a `•••` menu. **Add the new card *before*
   removing the old one**, or the subscription is interrupted. A default card
   shows *Edit* but not *Remove*.

Three behaviours are worth copying because they prevent real harm:

- **Cancel keeps the paid period.** It stops renewal, never access.
- **Replace, don't remove-then-add.** The ordering is a safety property.
- **Billing details are historical.** Editing them never rewrites old invoices.

One thing *not* to copy: OpenAI's docs are full of "on some accounts this is
under Settings → Account instead", because the layout drifted over years. A
billing screen that moves is worse than one that is plain.

## Where Revluma must diverge (and why)

Copying the model wholesale would produce a confident lie, because Paystack is
not Stripe:

| ChatGPT model | Revluma reality | What we build |
|---|---|---|
| Several saved cards, add/remove | Paystack keeps the card; we can only read brand/last 4/expiry from the latest payment, and hand the merchant to Paystack's hosted page to replace it | One card on file + "Update card" → Paystack hosted page. No fake `•••` menu. |
| Editable billing info | Not stored anywhere today | Real CRUD: `billing_profiles`, applied to future invoices (matches OpenAI's own semantics). |
| Cancel at any time, period ends | Same — and Paystack never retries a failed charge, so recovery needs a real retry button | Cancel with explicit end date; past-due offers **Try payment again**. |
| Single renewal model | Upgrades are charged the prorated difference *now*; downgrades become credit at period end | Show the exact consequence before the click. |
| No pricing in the panel | Merchants need to compare plans | Plan change route, with the quote shown first. |

## Structure

Settings → Billing **remains the shell** (one nav entry, four tabs). The tabs
stop being four separate pages with four headers and become one continuous
document with a section rail: `Overview · Plan · Payment methods · Invoices`.

## Tokens — use the house system, do not introduce a second palette

`--rv-*` roles via Tailwind (`text-ink`, `bg-panel`, `border-line`,
`bg-brand-strong`, `text-ink-muted`, `bg-wash`, `badge*`). Brand violet is for
the primary action, selection and focus **only** — this is the discipline the
settings shell already enforces. No new hex values.

The skill proposed a generic blue (`#2563EB`) + orange CTA. Rejected: it
contradicts an existing, coherent brand system. The skill's *structural*
guidance is what we take.

## Rules carried from the skill

- Confirmation dialog before any irreversible action (High severity).
- Empty states name the next action, never blank space.
- Skeleton loaders over spinners for content-shaped regions.
- Focus ring visible on every control; `prefers-reduced-motion` respected.
- No emoji as icons; Lucide only, one stroke family.
- Text contrast ≥ 4.5:1 in light and dark; verify dark independently.
- Destructive actions are never styled as primary brand.

## Anti-patterns

- A "Change plan" button that navigates somewhere with no quote.
- A cancel button that looks like the main action.
- Showing a card you cannot actually act on without saying so.
- Inventing a billing address the merchant never entered.

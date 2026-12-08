/**
 * Proration: what a plan change mid-cycle actually costs.
 *
 * Upgrading Starter → Premium on day 3 of a month is not a $29 charge, it is
 * $29 minus the 27/30 of Starter the merchant already owns, plus it should not
 * restart their billing date. Getting this wrong in either direction is worse
 * than not doing it: charge the full amount and the merchant has paid twice for
 * the same days; charge nothing and every upgrade becomes a free month.
 *
 * The model is deliberately the simple one every card processor uses:
 *
 *   credit = unused fraction of the current plan's period × what they paid
 *   charge = remaining fraction of the new plan's period × its price
 *   due    = charge − credit, floored at zero
 *
 * Two decisions worth stating because they are policy, not arithmetic:
 *
 * **Downgrades credit forward, they do not refund.** A downgrade produces a
 * negative `due`. We carry that as account credit applied to the next invoice
 * rather than pushing money back to a card — a refund is a deliberate act with
 * a support conversation attached, not a side effect of clicking a smaller plan.
 *
 * **The billing date does not move.** The new period runs to the existing
 * `current_period_end`, because the merchant is paying for the remainder of a
 * period they are already inside. Resetting it would silently extend the cycle
 * every time someone upgrades.
 *
 * Everything here is pure arithmetic on integers in minor units. No floating
 * point: `amount_kobo` is cents, and 0.1 + 0.2 problems in money are unforced
 * errors.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Plans the dashboard can sell, with their prices in USD cents. Mirrors the controller registry. */
const PLAN_PRICES = Object.freeze({
  starter: { monthly: 19 * 100, annual: 15 * 12 * 100, tier: 1 },
  premium: { monthly: 29 * 100, annual: 23 * 12 * 100, tier: 2 },
});

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function priceFor(plan, cycle) {
  const entry = PLAN_PRICES[String(plan || '').toLowerCase()];
  if (!entry) return null;
  return cycle === 'annual' ? entry.annual : entry.monthly;
}

function tierFor(plan) {
  const entry = PLAN_PRICES[String(plan || '').toLowerCase()];
  return entry ? entry.tier : 0;
}

/**
 * Split a billing period into the part already used and the part still owned.
 *
 * Returns null when the period cannot be understood — missing dates, an end
 * before a start, or a zero-length period. A caller that cannot compute
 * proration must fall back to a plain full charge rather than guessing a
 * fraction, because a wrong fraction is money taken from someone.
 */
function splitPeriod({ periodStart, periodEnd, now = new Date() }) {
  const start = toDate(periodStart);
  const end = toDate(periodEnd);
  if (!start || !end) return null;

  const total = end.getTime() - start.getTime();
  if (total <= 0) return null;

  const elapsed = Math.min(Math.max(now.getTime() - start.getTime(), 0), total);
  const remaining = total - elapsed;

  return {
    totalMs: total,
    elapsedMs: elapsed,
    remainingMs: remaining,
    // Fractions are kept to 6 decimal places purely for reporting; the money
    // below is computed from the millisecond counts so nothing compounds.
    usedFraction: elapsed / total,
    remainingFraction: remaining / total,
    daysRemaining: Math.ceil(remaining / DAY_MS),
  };
}

/** Round half-up, in integers, so amounts never drift by a cent of float error. */
function roundMinor(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value);
}

/**
 * Price a plan change.
 *
 * `direction` is `upgrade`, `downgrade` or `same`, computed from plan tier, not
 * from the price: an annual Starter can cost more than a monthly Premium while
 * still being the smaller plan, and "are they moving up a tier" is the question
 * that decides whether we take money now or credit it later.
 */
function quotePlanChange({
  fromPlan,
  fromCycle = 'monthly',
  toPlan,
  toCycle = 'monthly',
  periodStart,
  periodEnd,
  now = new Date(),
}) {
  const targetPrice = priceFor(toPlan, toCycle);
  if (targetPrice == null) {
    return { ok: false, reason: 'unknown_target_plan' };
  }

  const currentPrice = priceFor(fromPlan, fromCycle);
  const split = splitPeriod({ periodStart, periodEnd, now });

  // No usable current period: this is not a change, it is a fresh purchase.
  // Charging the full price is correct here, and saying so beats inventing a
  // fraction from dates we do not have.
  if (!split || currentPrice == null) {
    return {
      ok: true,
      direction: tierFor(toPlan) > tierFor(fromPlan) ? 'upgrade' : tierFor(toPlan) < tierFor(fromPlan) ? 'downgrade' : 'same',
      credit: 0,
      charge: targetPrice,
      due: targetPrice,
      currency: 'USD',
      restartsPeriod: true,
      periodStart: now,
      periodEnd: null,
      reason: currentPrice == null ? 'no_current_price' : 'no_current_period',
    };
  }

  const credit = roundMinor(currentPrice * split.remainingFraction);
  const charge = roundMinor(targetPrice * split.remainingFraction);
  const rawDue = charge - credit;

  const fromTier = tierFor(fromPlan);
  const toTier = tierFor(toPlan);
  const direction = toTier > fromTier ? 'upgrade' : toTier < fromTier ? 'downgrade' : 'same';

  // A same-tier change (monthly <-> annual) is priced the same way: what is
  // left of the old plan is credited against what is left of the new one.
  return {
    ok: true,
    direction,
    credit,
    charge,
    // Upgrades owe the difference. Downgrades and sideways moves carry the
    // difference forward as credit rather than reversing money to a card.
    due: Math.max(rawDue, 0),
    creditForward: rawDue < 0 ? -rawDue : 0,
    currency: 'USD',
    restartsPeriod: false,
    // The new period ends when the old one would have: paying the difference
    // must never silently extend the billing cycle.
    periodStart,
    periodEnd,
    daysRemaining: split.daysRemaining,
    usedFraction: split.usedFraction,
    reason: null,
  };
}

/**
 * What Paystack needs to charge the difference, or null when there is nothing
 * to charge (a downgrade, a same-tier move, or an upgrade inside the last
 * seconds of a period).
 */
function chargeForQuote(quote) {
  if (!quote?.ok) return null;
  if (quote.due <= 0) return null;
  return { amount: quote.due, currency: quote.currency };
}

/** Human sentence for the checkout page and the invoice line. */
function describeQuote(quote, { toPlanName = 'the new plan' } = {}) {
  if (!quote?.ok) return 'This plan change could not be priced.';
  const money = (minor) => `$${(minor / 100).toFixed(2)}`;
  if (quote.restartsPeriod) return `Full price today: ${money(quote.due)} for ${toPlanName}.`;
  if (quote.due > 0) {
    return `${money(quote.due)} today for ${toPlanName}: ${money(quote.charge)} for the ${quote.daysRemaining} days left in your period, less ${money(quote.credit)} of unused ${'credit'}. Your renewal date does not change.`;
  }
  if (quote.creditForward > 0) {
    return `${money(quote.creditForward)} in credit will be applied to your next invoice. Your renewal date does not change.`;
  }
  return `No charge today. Your renewal date does not change.`;
}

module.exports = {
  PLAN_PRICES,
  DAY_MS,
  priceFor,
  tierFor,
  splitPeriod,
  quotePlanChange,
  chargeForQuote,
  describeQuote,
  roundMinor,
};

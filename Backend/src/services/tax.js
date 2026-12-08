/**
 * Tax on subscription charges.
 *
 * Revluma sells to merchants in several countries, and a digital service sold
 * across a border is a tax question almost everywhere. Charging no tax at all is
 * not a neutral default: for a Nigerian business selling to a Nigerian
 * customer, VAT is due, and the liability lands on Revluma whether or not the
 * invoice said anything about it.
 *
 * What this module does is deliberately narrow:
 *
 *   - It decides the **rate** and the **label** from the merchant's billing
 *     country, using a small, explicit table rather than a live tax service.
 *   - It computes tax on a **tax-exclusive** price and rounds half-up in minor
 *     units, so the invoice total always equals subtotal + tax.
 *   - It records the rate it applied, on the invoice, at the time it applied it.
 *
 * What it does not do, and says so out loud: file returns, validate a VAT
 * number, handle US state sales tax, or reverse-charge B2B within the EU. Those
 * need a tax provider (Stripe Tax, Paddle, Karbon) and a conversation with an
 * accountant. A table here is enough to stop under-collecting; it is not enough
 * to be a tax system, and pretending otherwise would be the more dangerous bug.
 *
 * The table is data, not code, because rates change by law on dates we do not
 * control. `TAX_RATES_JSON` overrides it without a deploy, which is the same
 * escape hatch `SUBSCRIPTION_PAST_DUE_GRACE_DAYS` uses.
 */

const { roundMinor } = require('./proration');

/**
 * Default rates, by ISO 3166-1 alpha-2 country.
 *
 * `label` is what appears on the invoice. `rate` is a decimal fraction.
 *
 * Nigeria: 7.5% VAT on digital services, collected by the supplier.
 * South Africa: 15% VAT, and a foreign supplier of e-services is required to
 *   register once turnover passes the threshold.
 * Kenya: 16% VAT on digital marketplace supplies.
 * Ghana: 15% VAT plus levies; 15% is the headline rate and the conservative
 *   figure to collect.
 * EU: each member state sets its own rate; the table carries the country of the
 *   customer, and `eu-` entries are the ones we have a defensible number for.
 * US: no federal VAT, and state sales tax on SaaS varies by state and by
 *   registration status. We do not guess. A US merchant gets 0% and the invoice
 *   says tax was not collected, which is the honest position until a tax
 *   provider is wired up.
 */
const DEFAULT_RATES = Object.freeze({
  NG: { rate: 0.075, label: 'VAT (Nigeria)', registration: 'Revluma collects Nigerian VAT on digital services.' },
  ZA: { rate: 0.15, label: 'VAT (South Africa)', registration: 'Revluma collects South African VAT on e-services.' },
  KE: { rate: 0.16, label: 'VAT (Kenya)', registration: 'Revluma collects Kenyan VAT on digital supplies.' },
  GH: { rate: 0.15, label: 'VAT (Ghana)', registration: 'Revluma collects Ghanaian VAT on digital services.' },
  GB: { rate: 0.20, label: 'VAT (United Kingdom)', registration: 'Revluma collects UK VAT on digital services.' },
  IE: { rate: 0.23, label: 'VAT (Ireland)', registration: 'Revluma collects Irish VAT on electronic services.' },
  DE: { rate: 0.19, label: 'VAT (Germany)', registration: 'Revluma collects German VAT on electronic services.' },
  FR: { rate: 0.20, label: 'VAT (France)', registration: 'Revluma collects French VAT on electronic services.' },
  NL: { rate: 0.21, label: 'VAT (Netherlands)', registration: 'Revluma collects Dutch VAT on electronic services.' },
  ES: { rate: 0.21, label: 'VAT (Spain)', registration: 'Revluma collects Spanish VAT on electronic services.' },
  IT: { rate: 0.22, label: 'VAT (Italy)', registration: 'Revluma collects Italian VAT on electronic services.' },
  CA: { rate: 0.05, label: 'GST (Canada)', registration: 'Revluma collects Canadian GST on digital services.' },
  AU: { rate: 0.10, label: 'GST (Australia)', registration: 'Revluma collects Australian GST on digital services.' },
  IN: { rate: 0.18, label: 'GST (India)', registration: 'Revluma collects Indian GST on digital services.' },
});

/** Countries where we knowingly collect nothing, so the invoice can say why. */
const NO_TAX_REASON = Object.freeze({
  US: 'Sales tax on software varies by state and registration. Not collected.',
});

const COUNTRY_RE = /^[A-Z]{2}$/;

let overrides = null;

/** Parse `TAX_RATES_JSON` once. A malformed override must never break checkout. */
function rateOverrides(env = process.env) {
  if (overrides) return overrides;
  const raw = String(env.TAX_RATES_JSON || '').trim();
  if (!raw) {
    overrides = {};
    return overrides;
  }
  try {
    const parsed = JSON.parse(raw);
    overrides = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    // A typo in an environment variable must not take the billing page down.
    overrides = {};
  }
  return overrides;
}

/** Test seam: forget the parsed overrides. */
function resetOverrides() {
  overrides = null;
}

function normalizeCountry(country) {
  const code = String(country || '').trim().toUpperCase();
  return COUNTRY_RE.test(code) ? code : null;
}

/**
 * Which rate applies to a merchant in `country`.
 *
 * Unknown countries get 0% *and* `collected: false`, so the invoice can state
 * that no tax was applied instead of silently showing a clean zero that looks
 * like a deliberate exemption.
 */
function taxRuleFor(country, env = process.env) {
  const code = normalizeCountry(country);
  if (!code) {
    return { country: null, rate: 0, label: null, collected: false, reason: 'No billing country on file.' };
  }

  const custom = rateOverrides(env)[code];
  if (custom && typeof custom === 'object' && Number.isFinite(Number(custom.rate))) {
    return {
      country: code,
      rate: Math.min(Math.max(Number(custom.rate), 0), 1),
      label: typeof custom.label === 'string' && custom.label ? custom.label.slice(0, 60) : `Tax (${code})`,
      collected: Number(custom.rate) > 0,
      reason: null,
    };
  }

  const known = DEFAULT_RATES[code];
  if (known) {
    return { country: code, rate: known.rate, label: known.label, collected: true, reason: null };
  }

  return {
    country: code,
    rate: 0,
    label: NO_TAX_REASON[code] ? 'Tax not collected' : null,
    collected: false,
    reason: NO_TAX_REASON[code] || `No tax configured for ${code}.`,
  };
}

/**
 * Tax on a tax-exclusive subtotal, in minor units.
 *
 * `total` is guaranteed to be `subtotal + tax`, so an invoice never fails its
 * own arithmetic check.
 */
function computeTax(subtotalMinor, country, env = process.env) {
  const rule = taxRuleFor(country, env);
  const subtotal = Number.isFinite(Number(subtotalMinor)) ? Math.max(roundMinor(Number(subtotalMinor)), 0) : 0;
  const tax = rule.rate > 0 ? roundMinor(subtotal * rule.rate) : 0;
  return {
    subtotal,
    tax,
    total: subtotal + tax,
    rate: rule.rate,
    label: rule.label,
    country: rule.country,
    collected: rule.collected && tax > 0,
    reason: rule.reason,
  };
}

/**
 * The invoice lines a tax result produces.
 *
 * Tax is its own line, never folded into the plan price: a merchant comparing
 * their invoice to the pricing page needs to see both numbers.
 */
function taxLineItem(result, description = 'VAT') {
  if (!result?.collected) return [];
  return [{
    description: result.label || description,
    quantity: 1,
    unit_amount: result.tax,
    amount: result.tax,
    kind: 'tax',
  }];
}

/** Short human note for the checkout page, or null when nothing is collected. */
function taxNote(result) {
  if (!result) return null;
  if (result.collected) {
    return `${result.label} at ${(result.rate * 100).toFixed(2).replace(/\.?0+$/, '')}% is included in the total.`;
  }
  return result.reason || null;
}

module.exports = {
  DEFAULT_RATES,
  NO_TAX_REASON,
  normalizeCountry,
  taxRuleFor,
  computeTax,
  taxLineItem,
  taxNote,
  rateOverrides,
  resetOverrides,
};

// Proration, tax, invoice documents, dunning, reconciliation and checkout guards.
const { test } = require('node:test');
const assert = require('node:assert');

const { quotePlanChange, splitPeriod, describeQuote, chargeForQuote, roundMinor } = require('../proration');
const { computeTax, taxRuleFor, taxNote, resetOverrides, normalizeCountry } = require('../tax');
const { renderInvoicePdf, renderCreditNotePdf, escapeText, money } = require('../invoiceDocument');
const { planDunning, markSent, stageForDaysLeft, composeDunningEmail, runDunningPass } = require('../dunning');
const { canSettle, runReconciliationPass } = require('../reconciliation');
const { checkCheckoutAllowed, checkSpendCaps, guardCheckout, startOfUtcDay } = require('../checkoutGuards');

const DAY = 24 * 60 * 60 * 1000;
const PERIOD_START = new Date('2026-12-01T00:00:00Z');
const PERIOD_END = new Date('2027-01-01T00:00:00Z');

// ── Proration ──────────────────────────────────────────────────────────────

test('an upgrade is charged only for the remaining days', () => {
  // Dec 31-day month; upgrade on the 4th leaves 27.something days of the period.
  const quote = quotePlanChange({
    fromPlan: 'starter',
    toPlan: 'premium',
    periodStart: PERIOD_START,
    periodEnd: PERIOD_END,
    now: new Date('2026-12-04T00:00:00Z'),
  });

  assert.equal(quote.ok, true);
  assert.equal(quote.direction, 'upgrade');
  assert.ok(quote.due > 0 && quote.due < 2900, `due ${quote.due} should be a fraction of the price`);
  // 27/31 of the difference between the plans.
  const expected = roundMinor((2900 - 1900) * ((PERIOD_END - new Date('2026-12-04T00:00:00Z')) / (PERIOD_END - PERIOD_START)));
  assert.equal(quote.due, expected);
});

test('a full period gives the full price', () => {
  const quote = quotePlanChange({
    fromPlan: 'premium', toPlan: 'premium', periodStart: PERIOD_START, periodEnd: PERIOD_END, now: PERIOD_START,
  });
  assert.equal(quote.credit, 2900);
  assert.equal(quote.charge, 2900);
  assert.equal(quote.due, 0);
});

test('a downgrade credits forward instead of charging', () => {
  const quote = quotePlanChange({
    fromPlan: 'premium', toPlan: 'starter', periodStart: PERIOD_START, periodEnd: PERIOD_END,
    now: new Date('2026-12-04T00:00:00Z'),
  });
  assert.equal(quote.direction, 'downgrade');
  assert.equal(quote.due, 0, 'a downgrade never charges');
  assert.ok(quote.creditForward > 0, 'the difference is carried as credit');
});

test('an upgrade never extends the billing period', () => {
  const quote = quotePlanChange({
    fromPlan: 'starter', toPlan: 'premium', periodStart: PERIOD_START, periodEnd: PERIOD_END,
    now: new Date('2026-12-04T00:00:00Z'),
  });
  assert.equal(quote.restartsPeriod, false);
  assert.equal(quote.periodEnd.getTime(), PERIOD_END.getTime());
});

test('the last day of a period is nearly free to upgrade, not free', () => {
  const quote = quotePlanChange({
    fromPlan: 'starter', toPlan: 'premium', periodStart: PERIOD_START, periodEnd: PERIOD_END,
    now: new Date('2026-12-31T23:00:00Z'),
  });
  assert.ok(quote.due >= 0);
  assert.ok(quote.due < 200, `two hours of an upgrade should be cents, got ${quote.due}`);
});

test('a period that ended yesterday does not produce a negative charge', () => {
  const quote = quotePlanChange({
    fromPlan: 'starter', toPlan: 'premium', periodStart: PERIOD_START, periodEnd: PERIOD_END,
    now: new Date('2027-02-01T00:00:00Z'),
  });
  assert.ok(quote.due >= 0);
  assert.ok(quote.creditForward >= 0);
});

test('no current period falls back to the full price, and says why', () => {
  const quote = quotePlanChange({ fromPlan: 'starter', toPlan: 'premium', periodStart: null, periodEnd: null, now: PERIOD_START });
  assert.equal(quote.ok, true);
  assert.equal(quote.due, 2900);
  assert.equal(quote.restartsPeriod, true);
  assert.match(quote.reason, /period|price/);
});

test('an unknown target plan is refused rather than priced at zero', () => {
  const quote = quotePlanChange({ fromPlan: 'starter', toPlan: 'enterprise-ish', periodStart: PERIOD_START, periodEnd: PERIOD_END });
  assert.equal(quote.ok, false);
  assert.equal(quote.reason, 'unknown_target_plan');
});

test('a zero-length period is not a fraction', () => {
  assert.equal(splitPeriod({ periodStart: PERIOD_START, periodEnd: PERIOD_START }), null);
  assert.equal(splitPeriod({ periodStart: null, periodEnd: PERIOD_END }), null);
});

test('an annual plan is more expensive but a lower tier', () => {
  // Starter annual ($180) costs more than Premium monthly ($29), so direction
  // must come from the tier, not from the price.
  const quote = quotePlanChange({
    fromPlan: 'starter', fromCycle: 'annual', toPlan: 'premium', toCycle: 'monthly',
    periodStart: PERIOD_START, periodEnd: PERIOD_END, now: new Date('2026-12-04T00:00:00Z'),
  });
  assert.equal(quote.direction, 'upgrade');
});

test('only a positive amount produces a charge', () => {
  const upgrade = quotePlanChange({ fromPlan: 'starter', toPlan: 'premium', periodStart: PERIOD_START, periodEnd: PERIOD_END, now: new Date('2026-12-04T00:00:00Z') });
  const downgrade = quotePlanChange({ fromPlan: 'premium', toPlan: 'starter', periodStart: PERIOD_START, periodEnd: PERIOD_END, now: new Date('2026-12-04T00:00:00Z') });
  assert.deepEqual(chargeForQuote(upgrade), { amount: upgrade.due, currency: 'USD' });
  assert.equal(chargeForQuote(downgrade), null);
});

test('the quote sentence names the amount and promises no date change', () => {
  const quote = quotePlanChange({ fromPlan: 'starter', toPlan: 'premium', periodStart: PERIOD_START, periodEnd: PERIOD_END, now: new Date('2026-12-04T00:00:00Z') });
  const sentence = describeQuote(quote, { toPlanName: 'Premium' });
  assert.match(sentence, /\$\d+\.\d{2}/);
  assert.match(sentence, /renewal date does not change/);
});

// ── Tax ────────────────────────────────────────────────────────────────────

test('Nigerian VAT is collected on a Nigerian workspace', () => {
  const result = computeTax(1900, 'NG');
  assert.equal(result.tax, 143); // 142.5 rounded half-up
  assert.equal(result.total, 2043);
  assert.equal(result.collected, true);
  assert.match(result.label, /VAT \(Nigeria\)/);
});

test('total always equals subtotal plus tax', () => {
  for (const amount of [0, 1, 999, 1900, 2900, 18000, 27600, 123457]) {
    for (const country of ['NG', 'ZA', 'DE', 'US', 'GB', 'KE', 'XX', null]) {
      const r = computeTax(amount, country);
      assert.equal(r.subtotal + r.tax, r.total, `${amount} ${country}`);
    }
  }
});

test('an unknown country collects nothing and says so', () => {
  const result = computeTax(2900, 'XX');
  assert.equal(result.tax, 0);
  assert.equal(result.collected, false);
  assert.match(result.reason, /No tax configured/);
});

test('a US workspace collects nothing, with the real reason', () => {
  const result = computeTax(2900, 'US');
  assert.equal(result.tax, 0);
  assert.match(result.reason, /varies by state/);
});

test('a missing billing country is not guessed at', () => {
  const result = computeTax(2900, null);
  assert.equal(result.tax, 0);
  assert.match(result.reason, /No billing country/);
});

test('country codes are normalised and invalid ones rejected', () => {
  assert.equal(normalizeCountry('ng'), 'NG');
  assert.equal(normalizeCountry(' USA '), null);
  assert.equal(normalizeCountry(''), null);
  assert.equal(normalizeCountry(undefined), null);
  assert.equal(taxRuleFor('de').country, 'DE');
});

test('an environment override changes the rate without a deploy', () => {
  resetOverrides();
  const env = { TAX_RATES_JSON: JSON.stringify({ NG: { rate: 0.1, label: 'VAT (Nigeria, adjusted)' } }) };
  const result = computeTax(1000, 'NG', env);
  assert.equal(result.tax, 100);
  assert.match(result.label, /adjusted/);
  resetOverrides();
});

test('a malformed override is ignored rather than breaking checkout', () => {
  resetOverrides();
  const env = { TAX_RATES_JSON: '{not json at all' };
  const result = computeTax(1000, 'NG', env);
  assert.equal(result.tax, 75, 'falls back to the built-in 7.5%');
  resetOverrides();
});

test('taxNote is null-safe and explicit', () => {
  assert.equal(taxNote(null), null);
  assert.match(taxNote(computeTax(100, 'NG')), /7\.5%/);
  assert.match(taxNote(computeTax(100, 'US')), /not collected|varies/i);
});

// ── Invoice documents ──────────────────────────────────────────────────────

const INVOICE = {
  number: 'RVL-202612-ABC12345',
  status: 'paid',
  issued_at: '2026-12-01T00:00:00Z',
  plan_name: 'Premium',
  period_start: '2026-12-01T00:00:00Z',
  period_end: '2027-01-01T00:00:00Z',
  currency: 'USD',
  subtotal: 2900,
  tax: 218,
  tax_label: 'VAT (Nigeria)',
  total: 3118,
  bill_to: { name: 'Casa Carlini', email: 'owner@example.test' },
  line_items: [
    { description: 'Revluma Premium plan, billed monthly', amount: 2900 },
    { description: 'VAT (Nigeria)', amount: 218, kind: 'tax' },
  ],
  payment: { provider: 'paystack', reference: 'rev_org_1' },
};

test('an invoice renders as a structurally valid PDF', () => {
  const pdf = renderInvoicePdf(INVOICE);
  assert.equal(pdf.slice(0, 8).toString(), '%PDF-1.4');
  assert.equal(pdf.slice(-6).toString().trim(), '%%EOF');
  assert.ok(pdf.includes('%PDF'), 'has a header');
  // The xref offset must point at the xref table, or readers reject the file.
  const text = pdf.toString('latin1');
  const startxref = Number(/startxref\s+(\d+)/.exec(text)[1]);
  assert.equal(text.slice(startxref, startxref + 4), 'xref');
});

test('the same invoice renders to identical bytes', () => {
  assert.equal(Buffer.compare(renderInvoicePdf(INVOICE), renderInvoicePdf(INVOICE)), 0);
});

test('the invoice carries the amount, the tax and the reference', () => {
  const text = renderInvoicePdf(INVOICE).toString('latin1');
  assert.ok(text.includes('USD 29.00'), 'subtotal');
  assert.ok(text.includes('USD 2.18'), 'tax');
  assert.ok(text.includes('USD 31.18'), 'total');
  assert.ok(text.includes('rev_org_1'), 'payment reference');
  assert.ok(text.includes('RVL-202612-ABC12345'), 'invoice number');
});

test('a refunded invoice renders as a credit note', () => {
  const text = renderCreditNotePdf(INVOICE, { refund: { amount: 3118, status: 'processed', refund_reference: 'RF-1' } }).toString('latin1');
  assert.ok(text.includes('CREDIT NOTE'));
  assert.ok(text.includes('CN-RVL-202612-ABC12345'));
  assert.ok(text.includes('RF-1'));
});

test('an invoice with no line items still renders one', () => {
  const pdf = renderInvoicePdf({ number: 'RVL-1', total: 1900, currency: 'USD' });
  assert.ok(pdf.toString('latin1').includes('USD 19.00'));
});

test('PDF delimiters in text are escaped, not emitted raw', () => {
  // An unescaped parenthesis in a company name corrupts the stream.
  assert.equal(escapeText('a(b)c'), 'a\\(b\\)c');
  assert.equal(escapeText('back\\slash'), 'back\\\\slash');
  const pdf = renderInvoicePdf({ ...INVOICE, bill_to: { name: 'Acme (Lagos) Ltd \\ Co' } });
  assert.ok(pdf.toString('latin1').includes('Acme \\(Lagos\\) Ltd \\\\ Co'));
});

test('smart punctuation is transliterated rather than dropped', () => {
  assert.equal(escapeText('Dec 1 – Jan 1'), 'Dec 1 - Jan 1');
  assert.equal(escapeText('it’s'), "it's");
});

test('characters inside Latin-1 are kept, outside it degrade to a placeholder', () => {
  // ó and á are valid WinAnsi bytes and read correctly; Ł and ź are not.
  assert.equal(escapeText('Łódź'), '?ód?');
  assert.equal(escapeText('André'), 'André');
  const pdf = renderInvoicePdf({ ...INVOICE, bill_to: { name: '店主 Shop' } });
  assert.equal(pdf.slice(0, 8).toString(), '%PDF-1.4');
});

test('money formatting groups thousands and keeps the sign', () => {
  assert.equal(money(123456789, 'USD'), 'USD 1,234,567.89');
  assert.equal(money(-500, 'USD'), '-USD 5.00');
  assert.equal(money(0, 'NGN'), 'NGN 0.00');
});

// ── Dunning ────────────────────────────────────────────────────────────────

const NOW = new Date('2026-12-06T12:00:00Z');
const graceEndingIn = (days) => new Date(NOW.getTime() + days * DAY);

test('the ladder escalates: reminder, then final, then silence', () => {
  assert.equal(stageForDaysLeft(4), null, 'more than three days out: nothing yet');
  assert.equal(stageForDaysLeft(3), 'reminder');
  assert.equal(stageForDaysLeft(2), 'reminder');
  assert.equal(stageForDaysLeft(1), 'final');
  assert.equal(stageForDaysLeft(0), 'final');
  assert.equal(stageForDaysLeft(-5), 'final');
});

test('the first failure sends a reminder naming the workspace', () => {
  const plan = planDunning({ metadata: {}, graceEndsAt: graceEndingIn(3), now: NOW, companyName: 'Casa Carlini' });
  assert.equal(plan.send, true);
  assert.equal(plan.stage, 'reminder');
  assert.match(plan.message.text, /Casa Carlini/);
  assert.match(plan.message.text, /3 days/);
});

test('the final notice carries the actual date access ends', () => {
  const plan = planDunning({ metadata: {}, graceEndsAt: graceEndingIn(1), now: NOW, companyName: 'Casa Carlini' });
  assert.equal(plan.stage, 'final');
  assert.match(plan.message.text, /7 December 2026/);
  assert.match(plan.message.subject, /Last day/);
});

test('one stage is sent once, however often the job runs', () => {
  const metadata = markSent({}, 'reminder', { at: NOW, graceEndsAt: graceEndingIn(3) });
  const again = planDunning({ metadata, graceEndsAt: graceEndingIn(3), now: NOW });
  assert.equal(again.send, false);
  assert.equal(again.reason, 'already_sent');

  // Repeated runs of the same job must not produce a second email either.
  const twice = planDunning({ metadata: markSent(metadata, 'reminder', { at: NOW }), graceEndsAt: graceEndingIn(2), now: NOW });
  assert.equal(twice.send, false);
});

test('a reminder does not suppress the final notice', () => {
  const metadata = markSent({}, 'reminder', { at: NOW });
  const final = planDunning({ metadata, graceEndsAt: graceEndingIn(1), now: NOW });
  assert.equal(final.send, true);
  assert.equal(final.stage, 'final');
});

test('a final notice suppresses a late reminder', () => {
  const metadata = markSent({}, 'final', { at: NOW });
  const plan = planDunning({ metadata, graceEndsAt: graceEndingIn(2), now: NOW });
  assert.equal(plan.send, false);
});

test('a workspace outside the window is left alone', () => {
  const plan = planDunning({ metadata: {}, graceEndsAt: graceEndingIn(5), now: NOW });
  assert.equal(plan.send, false);
  assert.equal(plan.reason, 'outside_window');
});

test('a missing grace window sends nothing rather than a wrong date', () => {
  assert.equal(planDunning({ metadata: {}, graceEndsAt: null, now: NOW }).reason, 'no_grace_window');
});

test('stage history is retained, not overwritten', () => {
  const once = markSent({}, 'reminder', { at: NOW });
  const twice = markSent(once, 'final', { at: NOW });
  assert.deepEqual(twice.dunning.stages_sent, ['reminder', 'final']);
  assert.equal(twice.dunning.last_stage, 'final');
});

test('the email is short, says what still works and links to billing', () => {
  const { subject, text, html } = composeDunningEmail({
    stage: 'reminder', daysLeft: 3, graceEndsAt: graceEndingIn(3), companyName: 'Acme',
    billingUrl: 'https://getrevluma.com/dashboard/settings/billing',
  });
  assert.ok(subject.length < 80);
  assert.match(text, /still see every finding|keeps working/);
  assert.match(text, /https:\/\/getrevluma\.com\/dashboard\/settings\/billing/);
  assert.match(text, /nothing will be/i);
  assert.ok(html.includes('<a href='));
});

test('HTML in a company name cannot inject markup into the email', () => {
  const { html } = composeDunningEmail({
    stage: 'reminder', daysLeft: 2, graceEndsAt: graceEndingIn(2),
    companyName: '<script>alert(1)</script>', billingUrl: 'https://x.test',
  });
  assert.ok(!html.includes('<script>alert'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('a failed send is not marked as sent, so the next pass retries', async () => {
  const prisma = fakeDunningPrisma();
  let attempts = 0;
  const result = await runDunningPass(prisma, {
    now: NOW,
    logger: silentLogger(),
    send: async () => { attempts += 1; throw new Error('resend down'); },
  });
  assert.equal(result.failed, 1);
  assert.equal(result.sent, 0);
  assert.equal(attempts, 1);
  assert.equal(prisma.writes.length, 0, 'nothing was recorded as sent');
});

test('a successful send records the stage exactly once', async () => {
  const prisma = fakeDunningPrisma();
  let attempts = 0;
  const send = async () => { attempts += 1; };
  const first = await runDunningPass(prisma, { now: NOW, logger: silentLogger(), send });
  assert.equal(first.sent, 1);
  assert.equal(prisma.writes.length, 1);
  assert.deepEqual(prisma.writes[0].metadata.dunning.stages_sent, ['reminder']);

  // Second pass reads the row back and sends nothing.
  prisma.applyWrites();
  const second = await runDunningPass(prisma, { now: NOW, logger: silentLogger(), send });
  assert.equal(second.sent, 0);
  assert.equal(attempts, 1);
});

test('a dry run sends nothing and records nothing', async () => {
  const prisma = fakeDunningPrisma();
  const result = await runDunningPass(prisma, {
    now: NOW, logger: silentLogger(), dryRun: true,
    send: async () => { throw new Error('must not send'); },
  });
  assert.equal(result.sent, 1);
  assert.equal(prisma.writes.length, 0);
});

function silentLogger() {
  return { info() {}, warn() {}, error() {} };
}

/** Minimal prisma double for the dunning pass. */
function fakeDunningPrisma() {
  const invoice = {
    id: 'pt-1',
    metadata: {},
    amount_kobo: 1900,
    currency: 'USD',
    organization_id: 'org-1',
    status: 'success',
    created_at: NOW,
  };
  const writes = [];
  return {
    writes,
    applyWrites() { for (const w of writes) Object.assign(invoice, { metadata: w.metadata }); },
    subscriptions: {
      findMany: async () => [{ organization_id: 'org-1', updated_at: new Date(NOW.getTime() - 0), plan: 'starter' }],
    },
    payment_transactions: {
      findFirst: async () => ({ ...invoice }),
      update: async ({ data }) => { writes.push(data); return { ...invoice, ...data }; },
    },
    organizations: { findUnique: async () => ({ company_name: 'Casa Carlini' }) },
    organization_members: { findFirst: async () => ({ user_id: 'u-1' }) },
    users: { findUnique: async () => ({ email: 'owner@example.test' }) },
  };
}

// ── Reconciliation ─────────────────────────────────────────────────────────

test('a verified charge settles only when amount and currency match', () => {
  const row = { amount_kobo: 1900, currency: 'USD' };
  assert.equal(canSettle(row, { ok: true, status: 'success', amount: 1900, currency: 'USD' }).settle, true);
  assert.equal(canSettle(row, { ok: true, status: 'success', amount: 2900, currency: 'USD' }).reason, 'amount_mismatch');
  assert.equal(canSettle(row, { ok: true, status: 'success', amount: 1900, currency: 'NGN' }).reason, 'currency_mismatch');
  assert.equal(canSettle(row, { ok: true, status: 'failed', amount: 1900, currency: 'USD' }).reason, 'status_failed');
  assert.equal(canSettle(row, { ok: false, reason: 'timeout' }).settle, false);
});

test('reconciliation settles a pending charge Paystack says succeeded', async () => {
  const prisma = fakeReconciliationPrisma();
  const result = await runReconciliationPass(prisma, {
    now: NOW,
    logger: silentLogger(),
    verify: async () => ({ ok: true, status: 'success', amount: 1900, currency: 'USD', paidAt: NOW.toISOString() }),
  });

  assert.equal(result.pending_examined, 1);
  assert.equal(result.settled, 1);
  assert.equal(prisma.paymentWrites.length, 1);
  assert.equal(prisma.paymentWrites[0].data.status, 'success');
  assert.equal(prisma.subscriptionWrites.length, 1, 'the period is granted too');
  // The reference stays a pending row's reference; nothing new is created.
  assert.equal(prisma.created, 0);
});

test('reconciliation never settles a charge with the wrong amount', async () => {
  const prisma = fakeReconciliationPrisma();
  const result = await runReconciliationPass(prisma, {
    now: NOW,
    logger: silentLogger(),
    verify: async () => ({ ok: true, status: 'success', amount: 1, currency: 'USD' }),
  });
  assert.equal(result.settled, 0);
  assert.equal(result.mismatched, 1);
  assert.equal(prisma.paymentWrites.length, 0, 'a mismatch is never auto-honoured');
});

test('reconciliation leaves a still-pending charge alone', async () => {
  const prisma = fakeReconciliationPrisma();
  const result = await runReconciliationPass(prisma, {
    now: NOW, logger: silentLogger(), verify: async () => ({ ok: true, status: 'pending', amount: 1900, currency: 'USD' }),
  });
  assert.equal(result.still_pending, 1);
  assert.equal(prisma.paymentWrites.length, 0);
});

test('a dry run reports what it would settle without writing', async () => {
  const prisma = fakeReconciliationPrisma();
  const result = await runReconciliationPass(prisma, {
    now: NOW, logger: silentLogger(), dryRun: true,
    verify: async () => ({ ok: true, status: 'success', amount: 1900, currency: 'USD' }),
  });
  assert.equal(result.settled, 1);
  assert.equal(prisma.paymentWrites.length, 0);
});

test('an unconfigured Paystack key is not treated as a failure', async () => {
  const prisma = fakeReconciliationPrisma();
  const result = await runReconciliationPass(prisma, {
    now: NOW, logger: silentLogger(), verify: async () => ({ ok: false, reason: 'not_configured' }),
  });
  assert.equal(result.unverifiable, 1);
  assert.equal(result.settled, 0);
});

test('a second pass cannot settle the same row twice', async () => {
  const prisma = fakeReconciliationPrisma();
  const verify = async () => ({ ok: true, status: 'success', amount: 1900, currency: 'USD' });
  await runReconciliationPass(prisma, { now: NOW, logger: silentLogger(), verify });
  // The conditional updateMany only matches rows still `pending`.
  prisma.rows[0].status = 'success';
  const second = await runReconciliationPass(prisma, { now: NOW, logger: silentLogger(), verify });
  assert.equal(second.settled, 0);
});

function fakeReconciliationPrisma() {
  const rows = [{
    id: 'pt-1', organization_id: 'org-1', paystack_reference: 'rev_1',
    amount_kobo: 1900, currency: 'USD', plan: 'starter', metadata: { billing_cycle: 'monthly' }, status: 'pending',
    created_at: new Date(NOW.getTime() - 60 * 60 * 1000),
  }];
  const paymentWrites = [];
  const subscriptionWrites = [];
  return {
    rows, paymentWrites, subscriptionWrites, created: 0,
    payment_transactions: {
      findMany: async () => rows.filter((r) => r.status === 'pending'),
      create: async () => { this.created += 1; },
      updateMany: async ({ where, data }) => {
        const row = rows.find((r) => r.id === where.id && r.status === where.status);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        paymentWrites.push({ where, data });
        return { count: 1 };
      },
    },
    subscriptions: {
      findMany: async () => [],
      updateMany: async ({ data }) => { subscriptionWrites.push({ data }); return { count: 1 }; },
    },
  };
}

// ── Checkout guards ────────────────────────────────────────────────────────

test('a live checkout is resumed, not duplicated', async () => {
  const prisma = fakeGuardPrisma({ open: { paystack_reference: 'rev_open', created_at: new Date(NOW.getTime() - 60000) } });
  const result = await checkCheckoutAllowed(prisma, { organizationId: 'org-1', now: NOW });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'checkout_in_progress');
  assert.equal(result.existingReference, 'rev_open');
});

test('an abandoned checkout does not block a new one forever', async () => {
  const prisma = fakeGuardPrisma({ open: { paystack_reference: 'rev_old', created_at: new Date(NOW.getTime() - 2 * 60 * 60 * 1000) } });
  const result = await checkCheckoutAllowed(prisma, { organizationId: 'org-1', now: NOW });
  assert.equal(result.allowed, true);
});

test('per-workspace limits stop a loop that rotates IPs', async () => {
  const prisma = fakeGuardPrisma({ lastHour: 5 });
  const result = await checkCheckoutAllowed(prisma, { organizationId: 'org-1', now: NOW });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'too_many_checkouts_hour');
});

test('the daily checkout limit is separate from the hourly one', async () => {
  const prisma = fakeGuardPrisma({ lastHour: 2, today: 12 });
  const result = await checkCheckoutAllowed(prisma, { organizationId: 'org-1', now: NOW });
  assert.equal(result.reason, 'too_many_checkouts_day');
});

test('a workspace under its limits is allowed', async () => {
  const prisma = fakeGuardPrisma({ lastHour: 1, today: 2 });
  assert.equal((await checkCheckoutAllowed(prisma, { organizationId: 'org-1', now: NOW })).allowed, true);
});

test('spend caps count charged money, and stop at the ceiling', async () => {
  const prisma = fakeGuardPrisma({ charged: 19999 });
  assert.equal((await checkSpendCaps(prisma, { organizationId: 'org-1', now: NOW })).allowed, true);
  const over = fakeGuardPrisma({ charged: 20000 });
  const result = await checkSpendCaps(over, { organizationId: 'org-1', now: NOW });
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'daily_charge_cap');
});

test('attempts are capped even when nothing completes', async () => {
  // An attempt cap counts initializations, which the same daily query serves.
  const prisma = fakeGuardPrisma({ today: 20, charged: 0 });
  const result = await checkSpendCaps(prisma, { organizationId: 'org-1', now: NOW });
  assert.equal(result.reason, 'daily_attempt_cap');
});

test('the guard returns client-ready rejections', async () => {
  const inProgress = await guardCheckout(fakeGuardPrisma({ open: { paystack_reference: 'rev_x', created_at: new Date(NOW.getTime() - 1000) } }), { organizationId: 'org-1', now: NOW });
  assert.equal(inProgress.ok, false);
  assert.equal(inProgress.status, 409);
  assert.equal(inProgress.body.code, 'CHECKOUT_IN_PROGRESS');

  const capped = await guardCheckout(fakeGuardPrisma({ charged: 50000 }), { organizationId: 'org-1', now: NOW });
  assert.equal(capped.status, 429);
  assert.equal(capped.body.code, 'CHECKOUT_SPEND_CAP');
});

test('the guard passes a healthy workspace', async () => {
  const result = await guardCheckout(fakeGuardPrisma({}), { organizationId: 'org-1', now: NOW });
  assert.equal(result.ok, true);
});

test('a limit of zero would lock out every checkout, so it is not honoured', () => {
  // Guards against an env var typo taking billing offline.
  const { limitsFromEnv } = require('../checkoutGuards');
  const limits = limitsFromEnv({ CHECKOUT_LIMIT_PER_HOUR: 'abc' });
  assert.equal(limits.checkoutsPerHour, 5);
});

test('the UTC day boundary is midnight, not local time', () => {
  assert.equal(startOfUtcDay(new Date('2026-12-06T23:59:59Z')).toISOString(), '2026-12-06T00:00:00.000Z');
});

function fakeGuardPrisma({ open = null, lastHour = 0, today = 0, charged = 0, attempts = 0 } = {}) {
  const midnight = startOfUtcDay(new Date('2026-12-06T12:00:00Z')).getTime();
  return {
    payment_transactions: {
      // Honour the TTL the service passes in. A fake that always returns the
      // open row would hide the case that matters most: a checkout the merchant
      // abandoned two hours ago must not block them forever.
      findFirst: async ({ where }) =>
        open && new Date(open.created_at).getTime() >= new Date(where.created_at.gte).getTime() ? open : null,
      count: async ({ where }) => {
        const from = new Date(where.created_at.gte).getTime();
        // The daily queries start at midnight; the hourly ones start at now-1h.
        return from === midnight ? today : lastHour;
      },
      aggregate: async () => ({ _sum: { amount_kobo: charged } }),
    },
  };
}

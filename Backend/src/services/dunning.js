/**
 * Dunning: what happens between "the card failed" and "the workspace is
 * read-only".
 *
 * ## Paystack does not retry a failed subscription charge
 *
 * This is documented, and it changes what dunning is for. Paystack attempts the
 * debit once on the payment date; if it fails it sets the subscription to
 * `attention` and waits for the *next* payment date — a month away. So there is
 * no automatic retry to sit on top of, and a merchant who fixes nothing spends a
 * month read-only.
 *
 * `retryDueCharges` below is therefore the retry: an explicit
 * `/transaction/charge_authorization` against the stored card when someone clicks
 * "try again". The emails point at that, not at a Paystack retry that will not
 * happen. The card-update link is the other way out, for a card that is simply
 * dead.
 *
 * What this module still does not do, deliberately: retry on a schedule nobody
 * asked for. Charging a declining card repeatedly costs the merchant bank fees
 * and gets the integration flagged. A retry is a request, not a background act.
 *
 * `invoice.payment_failed` used to write `past_due` and stop. Nothing told the
 * merchant, nothing retried, and the grace window in `subscriptionState` expired
 * in silence. A merchant found out by hitting a wall.
 *
 * This module is the missing middle. It decides who needs to hear from us, how
 * urgently, and when to stop asking.
 *
 * Three rules, each of which exists because of a specific failure:
 *
 * 1. **At most one email per stage, ever.** Payment failures are noisy: Paystack
 *    retries a declining card and fires `invoice.payment_failed` each time. A
 *    merchant who gets six identical emails about one dead card stops reading
 *    them, which is worse than sending none. Stage progress is recorded on the
 *    invoice row's metadata.
 *
 * 2. **The email carries the date access ends, not a vague warning.** "Your card
 *    failed" is ignorable; "your workspace becomes read-only on 9 December" is
 *    not, and it is the only sentence that makes someone open the billing page.
 *
 * 3. **Escalate, then stop.** Reminder, then a final notice on the last day. No
 *    daily drip. A merchant who has decided to leave should be allowed to.
 *
 * The stage ladder is derived from days remaining rather than from a schedule
 * stored at failure time, so a downtime window cannot skip a rung: whenever the
 * job next runs, it sends the stage that is *currently* true.
 */

const logger = require('../utils/logger');
const { sendMail } = require('../utils/mailer');
const { daysRemaining } = require('./subscriptionState');

/**
 * Stages, in order. `atOrBelowDays` is the threshold that makes a stage current.
 *
 * - `reminder` fires as soon as a payment fails: day 3 of a 3-day window.
 * - `final` fires when a day or less remains, so it lands the day before access
 *   ends rather than after.
 */
const STAGES = Object.freeze([
  { id: 'reminder', atOrBelowDays: 3 },
  { id: 'final', atOrBelowDays: 1 },
]);

/**
 * Most urgent stage first.
 *
 * The ladder must be walked from the sharpest threshold down: with `reminder`
 * first, every `daysLeft <= 3` matched it and `final` was unreachable, so the
 * last-day notice never sent.
 */
const STAGES_BY_URGENCY = Object.freeze(
  [...STAGES].sort((a, b) => a.atOrBelowDays - b.atOrBelowDays),
);

const STAGE_ORDER = Object.freeze(STAGES.reduce((acc, stage, index) => ({ ...acc, [stage.id]: index }), {}));

function stageForDaysLeft(daysLeft) {
  if (!Number.isFinite(daysLeft)) return null;
  for (const stage of STAGES_BY_URGENCY) {
    if (daysLeft <= stage.atOrBelowDays) return stage.id;
  }
  return null;
}

/** Has this stage (or a later one) already been sent for this invoice? */
function alreadySent(metadata, stage) {
  const dunning = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata.dunning : null;
  if (!dunning || typeof dunning !== 'object') return false;
  const sent = dunning.stages_sent;
  if (!Array.isArray(sent)) return false;
  const sentIndex = STAGE_ORDER[stage];
  return sent.some((entry) => STAGE_ORDER[entry] >= sentIndex);
}

/** Record a stage as sent, keeping the whole history so the ladder is auditable. */
function markSent(metadata, stage, { at = new Date(), graceEndsAt = null } = {}) {
  const base = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
  const dunning = base.dunning && typeof base.dunning === 'object' ? base.dunning : {};
  const stages = Array.isArray(dunning.stages_sent) ? dunning.stages_sent.slice() : [];
  if (!stages.includes(stage)) stages.push(stage);
  return {
    ...base,
    dunning: {
      ...dunning,
      stages_sent: stages,
      last_stage: stage,
      last_sent_at: at.toISOString(),
      grace_ends_at: graceEndsAt ? graceEndsAt.toISOString() : (dunning.grace_ends_at || null),
    },
  };
}

function pluralDays(n) {
  return n === 1 ? '1 day' : `${n} days`;
}

/**
 * The email body. Plain text plus a minimal HTML wrapper; no images, no tracking
 * pixels, and a link that goes straight to the billing page.
 *
 * Written to be read by someone who is annoyed. Short, specific, no apology
 * theatre, and it says what still works.
 */
function composeDunningEmail({ stage, daysLeft, graceEndsAt, companyName, billingUrl, cardUpdateUrl = null }) {
  const total = pluralDays(Math.max(daysLeft, 0));
  const when = graceEndsAt
    ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(graceEndsAt))
    : null;

  const subject = stage === 'final'
    ? `Last day: your Revluma workspace becomes read-only${when ? ` on ${when}` : ''}`
    : 'We could not charge your card';

  const opening = stage === 'final'
    ? `This is the last reminder.${when ? ` On ${when}` : ' Tomorrow'}, ${companyName || 'your workspace'} becomes read-only until the payment goes through.`
    : `The card we have on file for ${companyName || 'your workspace'} was declined. We will try again, but the payment needs to go through.`;

  const timeline = stage === 'final'
    ? `You have ${total} left. Everything you have made stays visible and stays yours — running new investigations is what stops.`
    : `Everything keeps working for ${total}. After that the workspace becomes read-only: you can still see every finding, store and report, but starting new work needs an active plan.`;

  // Prefer Paystack's hosted card form when we have a subscription to update:
  // the billing page can only send them to a checkout, and a checkout is blocked
  // while a plan is active. This link is the one place the card can change.
  const actionUrl = cardUpdateUrl || billingUrl;

  const text = [
    opening,
    '',
    timeline,
    '',
    `Update your payment method: ${actionUrl}`,
    '',
    'Nothing has been deleted, and nothing will be. Card declines are usually a bank block or an expired card rather than anything you did.',
    '',
    '— Revluma',
  ].join('\n');

  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f7f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px">
<tr><td style="padding:28px 28px 8px">
<p style="margin:0 0 16px;font-size:15px;line-height:1.6">${escapeHtml(opening)}</p>
<p style="margin:0 0 20px;font-size:15px;line-height:1.6">${escapeHtml(timeline)}</p>
<p style="margin:0 0 24px"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:#111827;color:#ffffff;text-decoration:none;padding:11px 18px;border-radius:8px;font-size:14px;font-weight:600">Update payment method</a></p>
<p style="margin:0 0 24px;font-size:14px;line-height:1.6;color:#4b5563">Nothing has been deleted, and nothing will be. Card declines are usually a bank block or an expired card rather than anything you did.</p>
<p style="margin:0;font-size:13px;color:#6b7280">— Revluma</p>
</td></tr></table></body></html>`;

  return { subject, text, html };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Work out what one past-due workspace needs, without sending anything.
 *
 * Pure, so the whole ladder is testable without a mailer, a clock or a database.
 * Returns `{ send: false, reason }` or the stage plus the message to send.
 */
function planDunning({
  metadata,
  graceEndsAt,
  now = new Date(),
  companyName = null,
  billingUrl = 'https://getrevluma.com/dashboard/settings/billing',
  cardUpdateUrl = null,
}) {
  const endsAt = graceEndsAt ? new Date(graceEndsAt) : null;
  if (!endsAt || Number.isNaN(endsAt.getTime())) {
    return { send: false, reason: 'no_grace_window' };
  }

  const daysLeft = daysRemaining(endsAt, now);
  const stage = stageForDaysLeft(daysLeft);
  if (!stage) return { send: false, reason: 'outside_window', daysLeft };

  if (alreadySent(metadata, stage)) {
    return { send: false, reason: 'already_sent', stage, daysLeft };
  }

  const message = composeDunningEmail({ stage, daysLeft, graceEndsAt: endsAt, companyName, billingUrl, cardUpdateUrl });
  return { send: true, stage, daysLeft, graceEndsAt: endsAt, message };
}

/**
 * Send the right email for every past-due workspace.
 *
 * Deliberately one pass, not a queue: the volume is a handful of merchants, and a
 * simple loop that is idempotent per stage is easier to reason about than a job
 * table. `dryRun` exists so this can be pointed at production before it is
 * trusted.
 */
async function runDunningPass(prisma, {
  now = new Date(),
  send = sendMail,
  logger: log = logger,
  billingUrl = 'https://getrevluma.com/dashboard/settings/billing',
  limit = 200,
  dryRun = false,
} = {}) {
  const subscriptions = await prisma.subscriptions.findMany({
    where: { status: 'past_due' },
    select: { organization_id: true, updated_at: true, plan: true },
    take: limit,
  });

  const results = { examined: subscriptions.length, sent: 0, skipped: 0, failed: 0, dryRun };

  for (const subscription of subscriptions) {
    // The grace window is anchored to `updated_at`, the same anchor
    // `resolveSubscriptionState` uses. Two different clocks here would mean the
    // email says one date and the product enforces another.
    const graceEndsAt = subscription.updated_at
      ? new Date(new Date(subscription.updated_at).getTime() + graceDays() * 86400000)
      : null;

    // The most recent paid invoice for this workspace is the one we are chasing.
    const invoice = await prisma.payment_transactions.findFirst({
      where: { organization_id: subscription.organization_id, status: 'success' },
      select: { id: true, metadata: true, amount_kobo: true, currency: true },
      orderBy: { created_at: 'desc' },
    });

    if (!invoice) {
      results.skipped += 1;
      continue;
    }

    const org = await prisma.organizations.findUnique({
      where: { id: subscription.organization_id },
      select: { company_name: true },
    });
    const owner = await prisma.organization_members.findFirst({
      where: { organization_id: subscription.organization_id, role: 'owner', status: 'active' },
      select: { user_id: true },
    });
    const user = owner
      ? await prisma.users.findUnique({ where: { id: owner.user_id }, select: { email: true } })
      : null;

    if (!user?.email) {
      results.skipped += 1;
      continue;
    }

    /**
     * A link to the card form, when there is a subscription to point at.
     *
     * Failures are swallowed on purpose: a dunning email with the billing page is
     * worse than one with the card form, but far better than no email at all.
     * The stage is only marked sent once this resolve completes, so a link
     * failure does not suppress the message.
     */
    let cardUpdateUrl = null;
    try {
      const sub = await prisma.subscriptions.findUnique({
        where: { organization_id: subscription.organization_id },
        select: { paystack_subscription_code: true },
      });
      if (sub?.paystack_subscription_code) {
        const { createManageLink } = require('./paystackSubscriptions');
        cardUpdateUrl = await createManageLink({ subscriptionCode: sub.paystack_subscription_code });
      }
    } catch (linkError) {
      log.warn('dunning_card_link_failed', {
        error_type: linkError?.code || linkError?.name || 'link_error',
      });
    }

    const plan = planDunning({
      metadata: invoice.metadata,
      graceEndsAt,
      now,
      companyName: org?.company_name || null,
      billingUrl,
      cardUpdateUrl,
    });

    if (!plan.send) {
      results.skipped += 1;
      continue;
    }

    if (dryRun) {
      results.sent += 1;
      log.info('dunning_dry_run', { stage: plan.stage, days_left: plan.daysLeft });
      continue;
    }

    try {
      await send({
        to: user.email,
        subject: plan.message.subject,
        text: plan.message.text,
        html: plan.message.html,
      });
      await prisma.payment_transactions.update({
        where: { id: invoice.id },
        data: { metadata: markSent(invoice.metadata, plan.stage, { at: now, graceEndsAt }) },
      });
      results.sent += 1;
      log.info('dunning_sent', { stage: plan.stage, days_left: plan.daysLeft });
    } catch (error) {
      // A failed send is not recorded as sent, so the next pass retries it.
      results.failed += 1;
      log.warn('dunning_send_failed', {
        stage: plan.stage,
        error_type: error?.code || error?.name || 'dunning_send_error',
      });
    }
  }

  return results;
}

/** Grace window length, read the same way `subscriptionState` reads it. */
function graceDays() {
  return Math.max(1, Number.parseInt(process.env.SUBSCRIPTION_PAST_DUE_GRACE_DAYS || '', 10) || 3);
}

module.exports = {
  STAGES,
  stageForDaysLeft,
  alreadySent,
  markSent,
  composeDunningEmail,
  planDunning,
  runDunningPass,
  graceDays,
  escapeHtml,
};

'use strict';

// Monthly automatic delivery: from the 2nd of each month, the previous
// month's report is generated and e-mailed to the store's recipients.
//
// Idempotent and self-healing. The scheduler calls this every hour; a month
// is e-mailed once (emailed_at on the issued version). A month that is
// pending (a payout still in transit) or blocked is retried every six hours
// and never e-mailed until it proves itself.

const { generatePayoutReport, emailReport } = require('./service');
const { previousPeriod } = require('./period');

const RETRY_MS = 6 * 60 * 60 * 1000;
const FIRST_DELIVERY_DAY = 2;

/**
 * The month due for delivery at `now`, or null before the 2nd. On the 2nd
 * (UTC) the previous month has ended in every time zone on Earth.
 */
function duePeriod(now) {
  const date = new Date(now);
  if (date.getUTCDate() < FIRST_DELIVERY_DAY) return null;
  const current = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  return previousPeriod(current);
}

function periodEndUtc(period) {
  const [year, month] = period.split('-').map(Number);
  return new Date(Date.UTC(year, month, 1));
}

async function runPayoutReportDeliveries(db, { now = new Date(), logger = console, generate = generatePayoutReport, deliver = emailReport } = {}) {
  const summary = { due_period: null, considered: 0, emailed: 0, waiting: 0, failed: 0, skipped: 0 };
  const period = duePeriod(now);
  if (!period) return summary;
  summary.due_period = period;
  const profiles = await db.payout_report_profiles.findMany({
    where: { auto_email: true },
    include: { stores: true },
  });
  for (const profile of profiles) {
    summary.considered += 1;
    const store = profile.stores;
    const recipients = Array.isArray(profile.recipients) ? profile.recipients : [];
    // Only months that end after delivery was switched on are sent, so
    // turning it on never mails a backlog of old months.
    if (!store || store.platform !== 'shopify' || store.status !== 'active' || recipients.length === 0
      || !profile.auto_email_enabled_at || profile.auto_email_enabled_at >= periodEndUtc(period)) {
      summary.skipped += 1;
      continue;
    }
    const delivered = await db.payout_reports.findFirst({ where: { store_id: store.id, period, emailed_at: { not: null } }, select: { id: true } });
    if (delivered) { summary.skipped += 1; continue; }
    if (profile.last_auto_attempt_at && new Date(now).getTime() - profile.last_auto_attempt_at.getTime() < RETRY_MS) {
      summary.skipped += 1;
      continue;
    }
    await db.payout_report_profiles.update({ where: { store_id: store.id }, data: { last_auto_attempt_at: new Date(now) } });
    try {
      const result = await generate(db, { store, period, trigger: 'scheduled', now: new Date(now) });
      if ((result.status === 'ready' || result.status === 'unchanged') && result.report) {
        await deliver(db, result.report, recipients, { now: new Date(now) });
        summary.emailed += 1;
        logger.info?.('payout_report_emailed', { store_id: store.id, period, report_id: result.report.id, recipients: recipients.length });
      } else {
        summary.waiting += 1;
        logger.warn?.('payout_report_not_issued', { store_id: store.id, period, status: result.status, codes: (result.problems || []).map((p) => p.code).slice(0, 10) });
      }
    } catch (error) {
      summary.failed += 1;
      logger.warn?.('payout_report_delivery_failed', { store_id: store.id, period, error_type: error?.code || error?.name || 'payout_report_error' });
    }
  }
  return summary;
}

module.exports = { runPayoutReportDeliveries, duePeriod, periodEndUtc, RETRY_MS };

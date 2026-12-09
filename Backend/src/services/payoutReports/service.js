'use strict';

// Payout report orchestration: fetch from Shopify, build and prove, persist
// an immutable version, render, deliver.

const fetchers = require('./shopifyPayouts');
const { buildPayoutReport } = require('./builder');
const { renderPayoutReportPdf } = require('./pdf');
const { renderPayoutReportDocx } = require('./docx');
const { renderPayoutReportXlsx } = require('./xlsx');
const { assertPeriod, assertTimeZone, periodBounds, periodClosed } = require('./period');
const { monthName } = require('./labels');
const { formatAmount, parseMicros } = require('./money');

const DAY_MS = 24 * 60 * 60 * 1000;

class PayoutReportError extends Error {
  constructor(code, message, statusCode = 409) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function companyFromProfile(profile) {
  return {
    legal_name: profile.legal_name,
    org_number: profile.org_number,
    vat_number: profile.vat_number,
    address_lines: Array.isArray(profile.address_lines) ? profile.address_lines : [],
    country: profile.country,
    report_language: profile.report_language,
    fiscal_year_end_month: profile.fiscal_year_end_month,
  };
}

function reportNumber(profile, period, version) {
  const prefix = profile.report_prefix || 'PR';
  return `${prefix}-${period}${version > 1 ? `-v${version}` : ''}`;
}

/** Translate Shopify failures into answers a merchant can act on. */
function classifyFetchError(error) {
  if (error instanceof fetchers.PayoutFetchError) return { code: error.code, message: error.message };
  const codes = (error?.shopifyErrors || []).flatMap((e) => e.codes || []).map(String);
  const messages = (error?.shopifyErrors || []).map((e) => e.message).join(' ');
  if (codes.includes('ACCESS_DENIED') || /access denied|required access/i.test(messages) || error?.status === 403) {
    return { code: 'SHOPIFY_PAYOUTS_ACCESS_DENIED', message: 'Shopify did not allow Revluma to read payouts. Reconnect the store in Integrations to grant payout access (the store owner must approve it).' };
  }
  if (error?.code === 'SHOPIFY_CREDENTIAL_UNUSABLE' || error?.code === 'SHOPIFY_ACCESS_TOKEN_MISSING' || error?.status === 401) {
    return { code: 'SHOPIFY_RECONNECT_REQUIRED', message: 'The Shopify connection needs to be renewed. Reconnect the store in Integrations.' };
  }
  return { code: error?.code || 'SHOPIFY_UNAVAILABLE', message: 'Shopify could not be reached. Nothing was issued; try again in a few minutes.' };
}

async function recordRun(db, { storeId, period, trigger, status, problems = [], errorCode = null, reportId = null }) {
  try {
    await db.payout_report_runs.create({
      data: { store_id: storeId, period, trigger, status, problems, error_code: errorCode, report_id: reportId },
    });
  } catch {
    // The audit row must never turn a correct answer into an error.
  }
}

/**
 * Fetch everything the builder needs for one store and month.
 */
async function collectShopifyData(store, period, now, { profile, fetch = fetchers } = {}) {
  const shop = await fetch.fetchShop(store);
  assertTimeZone(shop.timeZone);
  const bounds = periodBounds(period, shop.timeZone);
  if (!periodClosed(period, now, shop.timeZone)) return { shop, closed: false };
  // Widened by three days so a time-zone edge can never drop a payout; the
  // builder assigns each payout to its month by the local issue date.
  const allPayouts = await fetch.fetchPayoutsSince(store, new Date(bounds.start.getTime() - 3 * DAY_MS));
  const payouts = [];
  for (const payout of allPayouts) {
    const issued = new Date(payout.issuedAt).getTime();
    if (issued < bounds.start.getTime() - DAY_MS || issued >= bounds.end.getTime() + DAY_MS) continue;
    const status = String(payout.status || '').toUpperCase();
    const transactions = status === 'PAID' ? await fetch.fetchPayoutTransactions(store, payout) : null;
    payouts.push({ payout, transactions });
  }
  const laterPayouts = allPayouts.filter((p) => new Date(p.issuedAt).getTime() >= bounds.start.getTime());
  let yearEndTransactions = null;
  if (assertPeriod(period).month === (Number(profile?.fiscal_year_end_month) || 12)) {
    yearEndTransactions = await fetch.fetchTransactionsProcessedBetween(
      store, new Date(bounds.start.getTime() - DAY_MS), new Date(bounds.end.getTime() + DAY_MS));
  }
  return { shop, closed: true, payouts, laterPayouts, yearEndTransactions };
}

/**
 * Generate (or confirm) the report for a store and month.
 *
 * Resolves to { status, report?, problems } where status is
 *   ready      a new version was issued,
 *   unchanged  Shopify's data matches the latest issued version,
 *   pending    the month or a payout is not final yet,
 *   blocked    the data did not prove itself; nothing was issued,
 *   failed     Shopify could not be read; nothing was issued.
 */
async function generatePayoutReport(db, { store, period, trigger = 'manual', now = new Date(), fetch = fetchers } = {}) {
  assertPeriod(period);
  const profile = await db.payout_report_profiles.findUnique({ where: { store_id: store.id } });
  if (!profile) throw new PayoutReportError('PAYOUT_REPORT_PROFILE_REQUIRED', 'Add the company details first; they are printed on every page.');
  const missing = fetch.missingScopes(store);
  if (missing.length > 0) {
    const problems = [{ code: 'SHOPIFY_PAYOUTS_ACCESS_DENIED', message: 'Revluma does not have permission to read Shopify Payments payouts yet. Reconnect the store in Integrations to grant it.' }];
    await recordRun(db, { storeId: store.id, period, trigger, status: 'failed', problems, errorCode: 'SHOPIFY_PAYOUTS_ACCESS_DENIED' });
    return { status: 'failed', problems };
  }

  let data;
  try {
    data = await collectShopifyData(store, period, now, { profile, fetch });
  } catch (error) {
    if (error?.code === 'PAYOUT_REPORT_TIMEZONE_INVALID') throw error;
    const failure = classifyFetchError(error);
    await recordRun(db, { storeId: store.id, period, trigger, status: 'failed', problems: [failure], errorCode: failure.code });
    return { status: 'failed', problems: [failure] };
  }
  if (!data.closed) {
    const problems = [{ code: 'PERIOD_NOT_CLOSED', message: `${period} is not over yet in the store's time zone (${data.shop.timeZone}).` }];
    await recordRun(db, { storeId: store.id, period, trigger, status: 'pending', problems });
    return { status: 'pending', problems };
  }

  const built = buildPayoutReport({
    period, now, shop: data.shop, company: companyFromProfile(profile),
    payouts: data.payouts, laterPayouts: data.laterPayouts, yearEndTransactions: data.yearEndTransactions,
  });
  if (built.status !== 'ready') {
    await recordRun(db, { storeId: store.id, period, trigger, status: built.status, problems: built.problems });
    return { status: built.status, problems: built.problems };
  }

  const latest = await db.payout_reports.findFirst({ where: { store_id: store.id, period }, orderBy: { version: 'desc' } });
  if (latest && latest.fingerprint === built.fingerprint) {
    await recordRun(db, { storeId: store.id, period, trigger, status: 'unchanged', reportId: latest.id });
    return { status: 'unchanged', report: latest, problems: [] };
  }
  const version = (latest?.version || 0) + 1;
  let report;
  try {
    report = await db.$transaction(async (tx) => {
      const created = await tx.payout_reports.create({
        data: {
          store_id: store.id,
          period,
          version,
          status: 'ready',
          report_number: reportNumber(profile, period, version),
          fingerprint: built.fingerprint,
          payout_count: built.content.payouts.length,
          totals: built.content.totals,
          content: built.content,
          generated_at: now,
        },
      });
      await tx.payout_reports.updateMany({
        where: { store_id: store.id, period, status: 'ready', id: { not: created.id } },
        data: { status: 'superseded' },
      });
      return created;
    });
  } catch (error) {
    if (error?.code === 'P2002') {
      // Another request issued the same version at the same moment.
      const winner = await db.payout_reports.findFirst({ where: { store_id: store.id, period }, orderBy: { version: 'desc' } });
      if (winner && winner.fingerprint === built.fingerprint) return { status: 'unchanged', report: winner, problems: [] };
    }
    throw error;
  }
  await recordRun(db, { storeId: store.id, period, trigger, status: 'ready', reportId: report.id });
  return { status: 'ready', report, problems: [] };
}

// Every issued report can be downloaded in each of these formats. All three
// are drawn from the same frozen content, so they carry identical figures.
const REPORT_FORMATS = Object.freeze({
  pdf: { extension: 'pdf', contentType: 'application/pdf', render: renderPayoutReportPdf },
  docx: { extension: 'docx', contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', render: renderPayoutReportDocx },
  xlsx: { extension: 'xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', render: renderPayoutReportXlsx },
});

function reportFormat(format = 'pdf') {
  const key = String(format || 'pdf').toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(REPORT_FORMATS, key)) {
    throw new PayoutReportError('PAYOUT_REPORT_FORMAT_UNSUPPORTED', 'Choose PDF, Word (docx) or Excel (xlsx).', 400);
  }
  return REPORT_FORMATS[key];
}

function renderReport(report, format = 'pdf') {
  return reportFormat(format).render({
    content: report.content,
    fingerprint: report.fingerprint,
    report_number: report.report_number,
    version: report.version,
    generated_at: report.generated_at instanceof Date ? report.generated_at.toISOString() : report.generated_at,
  });
}

function fileName(report, format = 'pdf') {
  const store = String(report.content?.store?.domain || 'store').replace(/\.myshopify\.com$/, '').replace(/[^a-z0-9-]+/gi, '-');
  const number = String(report.report_number || 'report').replace(/[^a-z0-9-]+/gi, '-');
  return `Payout-report_${store}_${number}.${reportFormat(format).extension}`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function reportEmail(report) {
  const c = report.content;
  const lang = c.language;
  const month = monthName(c.period, lang);
  const totals = (c.totals || []).map((t) => `${formatAmount(parseMicros(t.net), t.currency, lang)} ${t.currency}`).join(' + ');
  const count = c.payouts.length;
  const sv = lang === 'sv';
  const subject = sv
    ? `Utbetalningsrapport ${month} – ${c.store.name} (${report.report_number})`
    : `Payout report ${month} – ${c.store.name} (${report.report_number})`;
  const lines = sv
    ? [
      'Hej,',
      `Bifogat finns utbetalningsrapporten från Shopify Payments för ${month} för ${c.company.legal_name} (${c.store.domain}).`,
      count > 0 ? `${count} utbetalning${count === 1 ? '' : 'ar'} till banken, netto ${totals}. Varje utbetalning är avstämd på öret mot sina transaktioner.` : 'Shopify gjorde inga utbetalningar till banken under perioden.',
      'Med vänliga hälsningar,\nRevluma',
    ]
    : [
      'Hello,',
      `Attached is the Shopify Payments payout report for ${month} for ${c.company.legal_name} (${c.store.domain}).`,
      count > 0 ? `${count} payout${count === 1 ? '' : 's'} to the bank, net ${totals}. Every payout is verified to the cent against its transactions.` : 'Shopify issued no payouts to the bank in this period.',
      'Kind regards,\nRevluma',
    ];
  return {
    subject,
    text: lines.join('\n\n'),
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#0b0f1a">${lines.map((l) => `<p>${escapeHtml(l).replace(/\n/g, '<br>')}</p>`).join('')}</div>`,
  };
}

async function emailReport(db, report, recipients, { sendMail = require('../../utils/mailer').sendMail, now = new Date() } = {}) {
  if (!Array.isArray(recipients) || recipients.length === 0) throw new PayoutReportError('PAYOUT_REPORT_NO_RECIPIENTS', 'Add at least one e-mail address in the report settings.');
  const pdf = await renderReport(report);
  const message = reportEmail(report);
  await sendMail({
    to: recipients,
    subject: message.subject,
    text: message.text,
    html: message.html,
    attachments: [{ filename: fileName(report), content: pdf.toString('base64'), type: 'application/pdf', disposition: 'attachment' }],
    idempotencyKey: `payout-report-${report.id}-${recipients.join(',')}`,
    customArgs: { kind: 'payout_report' },
  }, { kind: 'payout_report' });
  await db.payout_reports.update({ where: { id: report.id }, data: { emailed_at: now, emailed_to: recipients } });
}

module.exports = {
  PayoutReportError, REPORT_FORMATS, reportFormat, generatePayoutReport, collectShopifyData, renderReport, fileName, reportEmail, emailReport, reportNumber, classifyFetchError,
};

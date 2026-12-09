'use strict';

// Payout reports API (rev-payout-reports-v1). Tenant- and store-scoped: a
// store outside the caller's organization is a 404 with no existence leak.

const prisma = require('../configs/database').prisma;
const { requireMembership } = require('../utils/organizationContext');
const { normaliseProfileInput, publicProfile } = require('../services/payoutReports/profile');
const { generatePayoutReport, renderReport, fileName, emailReport, PayoutReportError, REPORT_FORMATS } = require('../services/payoutReports/service');
const { assertPeriod, previousPeriod } = require('../services/payoutReports/period');

const MANAGE_ROLES = new Set(['owner', 'admin']);
const MONTHS_LISTED = 13;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const inFlight = new Set();

async function scopedStore(req, res) {
  const membership = await requireMembership(prisma, req.user.id, req.user.tenantId);
  const storeId = String(req.params.storeId || '');
  if (!UUID.test(storeId)) { res.status(404).json({ success: false, error: 'Shopify store not found.' }); return null; }
  const store = await prisma.stores.findFirst({ where: { id: storeId, organization_id: membership.organization_id, platform: 'shopify' } });
  if (!store) { res.status(404).json({ success: false, error: 'Shopify store not found.' }); return null; }
  return { membership, store };
}

function requireManager(membership, res) {
  if (MANAGE_ROLES.has(membership.role)) return true;
  res.status(403).json({ success: false, error: 'Only the workspace owner or an admin can change payout report settings.' });
  return false;
}

function publicReport(row) {
  if (!row) return null;
  return {
    id: row.id,
    period: row.period,
    version: row.version,
    status: row.status,
    report_number: row.report_number,
    payout_count: row.payout_count,
    totals: row.totals,
    fingerprint: row.fingerprint,
    generated_at: row.generated_at,
    emailed_at: row.emailed_at,
    emailed_to: row.emailed_to,
  };
}

function publicRun(row) {
  if (!row) return null;
  return { period: row.period, status: row.status, problems: Array.isArray(row.problems) ? row.problems : [], trigger: row.trigger, created_at: row.created_at };
}

function currentPeriod(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

exports.getProfile = async (req, res, next) => {
  try {
    const scoped = await scopedStore(req, res);
    if (!scoped) return undefined;
    const row = await prisma.payout_report_profiles.findUnique({ where: { store_id: scoped.store.id } });
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({ success: true, data: { profile: publicProfile(row), can_manage: MANAGE_ROLES.has(scoped.membership.role) } });
  } catch (error) { return next(error); }
};

exports.updateProfile = async (req, res, next) => {
  try {
    const scoped = await scopedStore(req, res);
    if (!scoped) return undefined;
    if (!requireManager(scoped.membership, res)) return undefined;
    let input;
    try { input = normaliseProfileInput(req.body || {}); } catch (error) {
      if (error.statusCode === 400) return res.status(400).json({ success: false, code: error.code, error: error.message });
      throw error;
    }
    const existing = await prisma.payout_report_profiles.findUnique({ where: { store_id: scoped.store.id } });
    const now = new Date();
    const autoEnabledAt = input.auto_email ? (existing?.auto_email && existing.auto_email_enabled_at ? existing.auto_email_enabled_at : now) : null;
    const data = { ...input, auto_email_enabled_at: autoEnabledAt, updated_at: now };
    const row = await prisma.payout_report_profiles.upsert({
      where: { store_id: scoped.store.id },
      create: { store_id: scoped.store.id, organization_id: scoped.store.organization_id, ...data },
      update: data,
    });
    return res.status(200).json({ success: true, data: { profile: publicProfile(row), can_manage: true } });
  } catch (error) { return next(error); }
};

exports.listReports = async (req, res, next) => {
  try {
    const scoped = await scopedStore(req, res);
    if (!scoped) return undefined;
    const storeId = scoped.store.id;
    const periods = [];
    let period = previousPeriod(currentPeriod());
    for (let i = 0; i < MONTHS_LISTED; i++) { periods.push(period); period = previousPeriod(period); }
    const [profile, reports, runs] = await Promise.all([
      prisma.payout_report_profiles.findUnique({ where: { store_id: storeId } }),
      prisma.payout_reports.findMany({
        where: { store_id: storeId },
        orderBy: [{ period: 'desc' }, { version: 'desc' }],
        take: 200,
        select: { id: true, period: true, version: true, status: true, report_number: true, payout_count: true, totals: true, fingerprint: true, generated_at: true, emailed_at: true, emailed_to: true },
      }),
      prisma.payout_report_runs.findMany({ where: { store_id: storeId, period: { in: periods } }, orderBy: { created_at: 'desc' }, take: 300 }),
    ]);
    const months = periods.map((p) => {
      const versions = reports.filter((r) => r.period === p);
      const latestRun = runs.find((r) => r.period === p) || null;
      return {
        period: p,
        report: publicReport(versions.find((r) => r.status === 'ready') || null),
        versions: versions.map((r) => ({ id: r.id, version: r.version, status: r.status, report_number: r.report_number, generated_at: r.generated_at })),
        last_run: publicRun(latestRun),
      };
    });
    res.set('Cache-Control', 'no-store');
    return res.status(200).json({ success: true, data: { profile_complete: Boolean(profile), months } });
  } catch (error) { return next(error); }
};

exports.generateReport = async (req, res, next) => {
  try {
    const scoped = await scopedStore(req, res);
    if (!scoped) return undefined;
    const period = String(req.params.period || '');
    try { assertPeriod(period); } catch (error) { return res.status(400).json({ success: false, code: error.code, error: error.message }); }
    if (period >= currentPeriod()) return res.status(409).json({ success: false, code: 'PERIOD_NOT_CLOSED', error: 'A month can be reported once it is over.' });
    const key = `${scoped.store.id}:${period}`;
    if (inFlight.has(key)) return res.status(409).json({ success: false, code: 'PAYOUT_REPORT_IN_PROGRESS', error: 'This report is already being prepared.' });
    inFlight.add(key);
    try {
      const result = await generatePayoutReport(prisma, { store: scoped.store, period, trigger: 'manual', now: new Date() });
      return res.status(200).json({ success: true, data: { status: result.status, problems: result.problems || [], report: publicReport(result.report || null) } });
    } finally {
      inFlight.delete(key);
    }
  } catch (error) {
    if (error instanceof PayoutReportError || error?.code === 'PAYOUT_REPORT_PROFILE_REQUIRED') {
      return res.status(error.statusCode || 409).json({ success: false, code: error.code, error: error.message });
    }
    return next(error);
  }
};

async function scopedReport(req, res) {
  const scoped = await scopedStore(req, res);
  if (!scoped) return null;
  const reportId = String(req.params.reportId || '');
  const report = UUID.test(reportId) ? await prisma.payout_reports.findFirst({ where: { id: reportId, store_id: scoped.store.id } }) : null;
  if (!report) { res.status(404).json({ success: false, error: 'Report not found.' }); return null; }
  return { ...scoped, report };
}

// GET .../reports/:reportId/pdf | /docx | /xlsx
exports.downloadReport = async (req, res, next) => {
  try {
    const format = String(req.params.format || 'pdf').toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(REPORT_FORMATS, format)) {
      return res.status(404).json({ success: false, code: 'PAYOUT_REPORT_FORMAT_UNSUPPORTED', error: 'Choose PDF, Word (docx) or Excel (xlsx).' });
    }
    const scoped = await scopedReport(req, res);
    if (!scoped) return undefined;
    const file = await renderReport(scoped.report, format);
    const name = fileName(scoped.report, format);
    res.set({
      'Content-Type': REPORT_FORMATS[format].contentType,
      'Content-Length': String(file.length),
      'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Report-Fingerprint': scoped.report.fingerprint,
    });
    return res.status(200).send(file);
  } catch (error) { return next(error); }
};

exports.emailReportNow = async (req, res, next) => {
  try {
    const scoped = await scopedReport(req, res);
    if (!scoped) return undefined;
    if (!requireManager(scoped.membership, res)) return undefined;
    const profile = await prisma.payout_report_profiles.findUnique({ where: { store_id: scoped.store.id } });
    const recipients = Array.isArray(profile?.recipients) ? profile.recipients : [];
    if (recipients.length === 0) return res.status(409).json({ success: false, code: 'PAYOUT_REPORT_NO_RECIPIENTS', error: 'Add at least one e-mail address in the report settings.' });
    await emailReport(prisma, scoped.report, recipients);
    return res.status(200).json({ success: true, data: { emailed_to: recipients } });
  } catch (error) {
    if (error?.code === 'email_not_configured') return res.status(503).json({ success: false, code: 'EMAIL_UNAVAILABLE', error: 'E-mail is not available right now. Download the PDF instead.' });
    return next(error);
  }
};

exports._private = { publicReport, currentPeriod };

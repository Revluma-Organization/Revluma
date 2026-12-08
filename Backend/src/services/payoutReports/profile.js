'use strict';

// Validation of the company profile printed on payout reports.

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]{2,}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_RECIPIENTS = 5;

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400, code: 'PAYOUT_REPORT_PROFILE_INVALID' });
}

function text(value, field, { max, required = false, min = 0 } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw invalid(`${field} is required.`);
    return null;
  }
  if (typeof value !== 'string') throw invalid(`${field} must be text.`);
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (CONTROL.test(trimmed)) throw invalid(`${field} contains invalid characters.`);
  if (trimmed.length < min) throw invalid(`${field} is too short.`);
  if (trimmed.length > max) throw invalid(`${field} must be at most ${max} characters.`);
  return trimmed;
}

function normaliseProfileInput(body = {}) {
  const legal_name = text(body.legal_name, 'Legal company name', { max: 200, min: 2, required: true });
  const org_number = text(body.org_number, 'Organisation number', { max: 64 });
  const vat_number = text(body.vat_number, 'VAT number', { max: 64 });
  if (org_number && !/^[\p{L}\p{N} .\-/]+$/u.test(org_number)) throw invalid('Organisation number may contain letters, digits, spaces, dots, dashes and slashes only.');
  if (vat_number && !/^[\p{L}\p{N} .\-]+$/u.test(vat_number)) throw invalid('VAT number may contain letters, digits, spaces, dots and dashes only.');

  const rawLines = body.address_lines === undefined || body.address_lines === null ? [] : body.address_lines;
  if (!Array.isArray(rawLines) || rawLines.length > 4) throw invalid('Address must be at most four lines.');
  const address_lines = rawLines.map((line, index) => text(line, `Address line ${index + 1}`, { max: 120 })).filter(Boolean);
  const country = text(body.country, 'Country', { max: 80 });

  const report_language = body.report_language === undefined ? 'en' : body.report_language;
  if (!['en', 'sv'].includes(report_language)) throw invalid('Report language must be English or Swedish.');

  const fiscal_year_end_month = body.fiscal_year_end_month === undefined ? 12 : Number(body.fiscal_year_end_month);
  if (!Number.isInteger(fiscal_year_end_month) || fiscal_year_end_month < 1 || fiscal_year_end_month > 12) throw invalid('Fiscal year end must be a month from 1 to 12.');

  let report_prefix = text(body.report_prefix, 'Report number prefix', { max: 10 });
  if (report_prefix) {
    report_prefix = report_prefix.toUpperCase();
    if (!/^[A-Z0-9]{1,10}$/.test(report_prefix)) throw invalid('Report number prefix may contain letters and digits only (up to 10).');
  }

  const auto_email = body.auto_email === true;
  const rawRecipients = body.recipients === undefined || body.recipients === null ? [] : body.recipients;
  if (!Array.isArray(rawRecipients)) throw invalid('Recipients must be a list of e-mail addresses.');
  const recipients = [];
  for (const entry of rawRecipients) {
    const email = text(entry, 'E-mail address', { max: 254 });
    if (!email) continue;
    const lower = email.toLowerCase();
    if (!EMAIL.test(lower)) throw invalid(`${email} is not a valid e-mail address.`);
    if (!recipients.includes(lower)) recipients.push(lower);
  }
  if (recipients.length > MAX_RECIPIENTS) throw invalid(`At most ${MAX_RECIPIENTS} recipients.`);
  if (auto_email && recipients.length === 0) throw invalid('Add at least one e-mail address to send reports automatically.');

  return { legal_name, org_number, vat_number, address_lines, country, report_language, fiscal_year_end_month, report_prefix, auto_email, recipients };
}

function publicProfile(row) {
  if (!row) return null;
  return {
    legal_name: row.legal_name,
    org_number: row.org_number,
    vat_number: row.vat_number,
    address_lines: Array.isArray(row.address_lines) ? row.address_lines : [],
    country: row.country,
    report_language: row.report_language,
    fiscal_year_end_month: row.fiscal_year_end_month,
    report_prefix: row.report_prefix,
    auto_email: row.auto_email,
    recipients: Array.isArray(row.recipients) ? row.recipients : [],
    updated_at: row.updated_at,
  };
}

module.exports = { normaliseProfileInput, publicProfile, MAX_RECIPIENTS };

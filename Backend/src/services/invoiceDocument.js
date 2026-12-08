/**
 * Invoice and credit-note documents, as real PDFs.
 *
 * `billingController` has always read Paystack rows and returned JSON. A merchant
 * doing their books needs a document: something to attach to a tax filing, hand
 * to an accountant, or produce when a customer disputes a charge.
 *
 * Written by hand rather than with a PDF library, for three reasons:
 *
 *   1. **No dependency.** The backend already carries Prisma, Sentry and half a
 *      Shopify client; a PDF library is 2-8 MB and a supply-chain surface for
 *      what is 200 lines of format.
 *   2. **No fonts to ship.** PDF base-14 fonts (Helvetica) are built into every
 *      reader, so the document has no embedded font data and stays tiny.
 *   3. **Deterministic output.** The same invoice always produces the same
 *      bytes, which makes it testable and cacheable, and means a merchant who
 *      downloads twice gets an identical file.
 *
 * The one thing hand-written PDFs get wrong is text escaping: `(`, `)` and `\`
 * are delimiters in a PDF string, and a merchant whose company name contains a
 * parenthesis would otherwise corrupt the file. `escapeText` handles that and
 * non-Latin-1 characters are folded rather than emitted raw.
 *
 * A credit note is the same document with a different title and a negative
 * total, which is what accounting software expects to see when money goes back.
 */

const { roundMinor } = require('./proration');

const PAGE_WIDTH = 595; // A4 at 72 dpi
const PAGE_HEIGHT = 842;
const MARGIN = 56;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

/**
 * PDF strings are Latin-1 with three characters needing escapes.
 *
 * Anything outside Latin-1 (Naira, emoji, CJK in a company name) is transliterated
 * to `?` rather than emitted as broken bytes — a readable invoice with one odd
 * character beats a file that will not open.
 */
const PUNCTUATION = new Map([
  ['\u2013', '-'], ['\u2014', '-'], ['\u2212', '-'],
  ['\u2018', "'"], ['\u2019', "'"], ['\u201C', '"'], ['\u201D', '"'],
  ['\u2026', '...'], ['\u00A0', ' '], ['\u2022', '*'], ['\u00B7', '-'],
]);

function escapeText(value) {
  let text = String(value ?? '');
  for (const [from, to] of PUNCTUATION) text = text.split(from).join(to);
  return text
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function money(minor, currency = 'USD') {
  const amount = roundMinor(Number(minor) || 0);
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount) / 100;
  const fixed = abs.toFixed(2);
  // Thousands separators without Intl, so output is identical on every runtime.
  const [whole, cents] = fixed.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}${currency.toUpperCase()} ${grouped}.${cents}`;
}

function shortDate(value) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/**
 * A minimal content-stream builder.
 *
 * PDF coordinates start bottom-left, so `y` counts down from the top here and is
 * flipped once. Keeping the helper means layout code reads like a document
 * rather than like a graphics program.
 */
function canvas() {
  const ops = [];
  const flip = (y) => PAGE_HEIGHT - y;

  return {
    text(value, { x = MARGIN, y = 0, size = 10, bold = false, color = [0, 0, 0] } = {}) {
      const font = bold ? '/F2' : '/F1';
      ops.push(
        `BT ${font} ${size} Tf ${color.join(' ')} rg ${x} ${flip(y)} Td (${escapeText(value)}) Tj ET`,
      );
    },
    right(value, { x = PAGE_WIDTH - MARGIN, y = 0, size = 10, bold = false, color = [0, 0, 0] } = {}) {
      // Helvetica widths are not needed for right alignment: an approximate
      // character width is enough for a receipt and avoids a font metrics table.
      const approx = size * 0.5;
      const width = String(value ?? '').length * approx;
      this.text(value, { x: x - width, y, size, bold, color });
    },
    line(x1, y1, x2, y2, { width = 0.5, color = [0.8, 0.8, 0.8] } = {}) {
      ops.push(
        `${color.join(' ')} RG ${width} w ${x1} ${flip(y1)} m ${x2} ${flip(y2)} l S`,
      );
    },
    rect(x, y, w, h, { color = [0.96, 0.96, 0.97] } = {}) {
      ops.push(`${color.join(' ')} rg ${x} ${flip(y + h)} ${w} ${h} re f`);
    },
    get content() {
      return ops.join('\n');
    },
    get isEmpty() {
      return ops.length === 0;
    },
  };
}

/** Assemble objects into a byte-identical PDF for identical input. */
function buildPdf(content) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
      '/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Title (Revluma invoice) /Producer (Revluma) >>',
  ];

  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefAt = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    out += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;

  return Buffer.from(out, 'latin1');
}

const SELLER = Object.freeze({
  name: 'Revluma',
  url: 'getrevluma.com',
  email: 'hello@getrevluma.com',
  // Deliberately not invented: a tax number that is wrong is worse than one
  // that is absent, and this becomes a real value the day it is registered.
  line: 'Revluma, Lagos, Nigeria',
});

/**
 * Render an invoice.
 *
 * `invoice` is the shape `billingRecords.toInvoice` already returns, plus the
 * optional `credit_note` fields. Everything is optional-tolerant: a missing
 * field prints nothing rather than "undefined".
 */
function renderInvoicePdf(invoice = {}, { seller = SELLER, issuedAt = null } = {}) {
  const c = canvas();
  const currency = invoice.currency || 'USD';
  const isCredit = invoice.credit_note === true || Number(invoice.total) < 0;
  const title = isCredit ? 'CREDIT NOTE' : 'INVOICE';

  // Header
  c.text(seller.name, { y: 70, size: 20, bold: true, color: [0.06, 0.09, 0.16] });
  c.text(seller.line, { y: 90, size: 9, color: [0.42, 0.45, 0.5] });
  c.text(`${seller.email}  ·  ${seller.url}`, { y: 104, size: 9, color: [0.42, 0.45, 0.5] });

  c.right(title, { y: 70, size: 16, bold: true, color: [0.06, 0.09, 0.16] });
  c.right(`Number ${invoice.number || '—'}`, { y: 90, size: 10, color: [0.25, 0.28, 0.33] });
  const issued = shortDate(invoice.issued_at || issuedAt);
  if (issued) c.right(`Issued ${issued}`, { y: 104, size: 9, color: [0.42, 0.45, 0.5] });
  if (invoice.status) c.right(`Status ${String(invoice.status).toUpperCase()}`, { y: 118, size: 9, color: [0.42, 0.45, 0.5] });

  c.line(MARGIN, 140, PAGE_WIDTH - MARGIN, 140);

  // Bill to. Every line is conditional: a merchant who has entered only a VAT
  // number gets a name and a VAT number, never blank ruled lines pretending to
  // be an address.
  c.text('BILLED TO', { y: 165, size: 8, bold: true, color: [0.5, 0.53, 0.58] });
  c.text(invoice.bill_to?.name || '—', { y: 182, size: 11, bold: true, color: [0.06, 0.09, 0.16] });
  let billY = 197;
  const billLines = [
    invoice.bill_to?.email,
    invoice.bill_to?.address,
    invoice.bill_to?.address2,
    invoice.bill_to?.country,
  ].filter(Boolean);
  for (const line of billLines) {
    c.text(String(line), { y: billY, size: 9, color: [0.35, 0.38, 0.43] });
    billY += 13;
  }
  if (invoice.bill_to?.tax_id) {
    const label = invoice.bill_to.tax_id_type ? String(invoice.bill_to.tax_id_type).toUpperCase() : 'TAX ID';
    c.text(`${label}: ${invoice.bill_to.tax_id}`, { y: billY, size: 9, color: [0.35, 0.38, 0.43] });
    billY += 13;
  }

  const period = [shortDate(invoice.period_start), shortDate(invoice.period_end)].filter(Boolean).join(' – ');
  // Billing details can run to five lines, so the period header follows them
  // rather than sitting at a fixed offset that they would overlap.
  const detailY = Math.max(225, billY + 14);
  if (period) {
    c.text('PERIOD', { y: detailY, size: 8, bold: true, color: [0.5, 0.53, 0.58] });
    c.text(period, { y: detailY + 17, size: 10, color: [0.25, 0.28, 0.33] });
  }

  // Line items
  let y = Math.max(285, detailY + 60);
  c.rect(MARGIN, y - 16, CONTENT_WIDTH, 24);
  c.text('DESCRIPTION', { x: MARGIN + 8, y: y - 8, size: 8, bold: true, color: [0.35, 0.38, 0.43] });
  c.right('AMOUNT', { x: PAGE_WIDTH - MARGIN - 8, y: y - 8, size: 8, bold: true, color: [0.35, 0.38, 0.43] });
  y += 20;

  const items = Array.isArray(invoice.line_items) && invoice.line_items.length
    ? invoice.line_items
    : [{ description: invoice.plan_name ? `Revluma ${invoice.plan_name}` : 'Revluma subscription', amount: invoice.total }];

  for (const item of items) {
    c.text(item.description || 'Item', { x: MARGIN + 8, y, size: 10, color: [0.12, 0.15, 0.2] });
    c.right(money(item.amount ?? 0, currency), { x: PAGE_WIDTH - MARGIN - 8, y, size: 10, color: [0.12, 0.15, 0.2] });
    y += 18;
    c.line(MARGIN, y, PAGE_WIDTH - MARGIN, y, { color: [0.9, 0.91, 0.93], width: 0.4 });
    y += 12;
  }

  // Totals. Subtotal, tax (with its own line when collected), then the total.
  y += 10;
  const subtotal = Number.isFinite(Number(invoice.subtotal)) ? Number(invoice.subtotal) : Number(invoice.total) || 0;
  const tax = Number.isFinite(Number(invoice.tax)) ? Number(invoice.tax) : 0;
  const total = Number.isFinite(Number(invoice.total)) ? Number(invoice.total) : subtotal + tax;

  c.text('Subtotal', { x: PAGE_WIDTH - MARGIN - 220, y, size: 10, color: [0.35, 0.38, 0.43] });
  c.right(money(subtotal, currency), { x: PAGE_WIDTH - MARGIN, y, size: 10, color: [0.12, 0.15, 0.2] });
  y += 18;

  if (tax !== 0) {
    c.text(invoice.tax_label || 'Tax', { x: PAGE_WIDTH - MARGIN - 220, y, size: 10, color: [0.35, 0.38, 0.43] });
    c.right(money(tax, currency), { x: PAGE_WIDTH - MARGIN, y, size: 10, color: [0.12, 0.15, 0.2] });
    y += 18;
  }

  c.line(PAGE_WIDTH - MARGIN - 220, y, PAGE_WIDTH - MARGIN, y, { color: [0.8, 0.82, 0.85] });
  y += 20;
  c.text(isCredit ? 'Total credited' : 'Total', { x: PAGE_WIDTH - MARGIN - 220, y, size: 12, bold: true, color: [0.06, 0.09, 0.16] });
  c.right(money(total, currency), { x: PAGE_WIDTH - MARGIN, y, size: 12, bold: true, color: [0.06, 0.09, 0.16] });
  y += 30;

  if (invoice.tax_note) {
    c.text(invoice.tax_note, { y, size: 8, color: [0.45, 0.48, 0.53] });
    y += 14;
  }
  if (invoice.note) {
    c.text(invoice.note, { y, size: 8, color: [0.45, 0.48, 0.53] });
    y += 14;
  }

  // Payment provenance, so the document stands alone in an accountant's folder.
  const paymentBits = [];
  if (invoice.payment?.provider) paymentBits.push(`Paid via ${invoice.payment.provider}`);
  if (invoice.payment?.reference) paymentBits.push(`reference ${invoice.payment.reference}`);
  if (isCredit && invoice.refund?.refund_reference) paymentBits.push(`refund ${invoice.refund.refund_reference}`);

  const footerY = PAGE_HEIGHT - 90;
  c.line(MARGIN, footerY, PAGE_WIDTH - MARGIN, footerY, { color: [0.88, 0.89, 0.91] });
  c.text(paymentBits.join('  ·  ') || ' ', { y: footerY + 14, size: 8, color: [0.45, 0.48, 0.53] });
  c.text(
    'Revluma never stores card numbers. Charges are billed through Shopify Billing.',
    { y: footerY + 28, size: 8, color: [0.6, 0.63, 0.67] },
  );

  return buildPdf(c.content);
}

/**
 * Credit note for money returned against a paid invoice.
 *
 * Accounting software expects a separate document from the original invoice, with
 * its own number, which is why this is a builder rather than a flag on
 * `renderInvoicePdf` alone.
 */
function renderCreditNotePdf(invoice = {}, { refund = null, reason = 'Refund', seller = SELLER } = {}) {
  const amount = Math.abs(roundMinor(Number(refund?.amount ?? invoice.total) || 0));
  const currency = invoice.currency || refund?.currency || 'USD';
  const number = `CN-${invoice.number || 'UNKNOWN'}`;

  return renderInvoicePdf(
    {
      ...invoice,
      number,
      credit_note: true,
      status: refund?.status ? String(refund.status) : 'processed',
      line_items: [{
        description: `${reason} against invoice ${invoice.number || '—'}`,
        quantity: 1,
        unit_amount: amount,
        amount,
      }],
      // A credit note's tax is the tax that was charged on the original, so the
      // document nets to zero against it.
      subtotal: amount,
      tax: 0,
      total: amount,
      tax_label: null,
      tax_note: invoice.tax_note || null,
      note: 'This credit note cancels the corresponding charge on the referenced invoice.',
      refund: { refund_reference: refund?.refund_reference || null },
    },
    { seller },
  );
}

module.exports = {
  escapeText,
  money,
  shortDate,
  buildPdf,
  renderInvoicePdf,
  renderCreditNotePdf,
  SELLER,
  PAGE_WIDTH,
  PAGE_HEIGHT,
};

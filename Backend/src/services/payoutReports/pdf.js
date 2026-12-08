'use strict';

// Renders an issued payout report to PDF. The renderer only lays out the
// frozen report content; it never computes or rounds money. Totals printed
// here are the builder's exact sums, formatted for the reader.

const path = require('path');
const PDFDocument = require('pdfkit');
const { parseMicros, formatAmount, toDecimalString } = require('./money');
const { labels, monthName, typeLabel, statusLabel } = require('./labels');

const FONT_DIR = path.join(path.dirname(require.resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const FONTS = {
  R: path.join(FONT_DIR, 'DejaVuSans.ttf'),
  B: path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'),
  C: path.join(FONT_DIR, 'DejaVuSansCondensed.ttf'),
  CB: path.join(FONT_DIR, 'DejaVuSansCondensed-Bold.ttf'),
};

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 42;
const CONTENT_WIDTH = PAGE.width - 2 * MARGIN;
const CONTENT_TOP = 104;
const CONTENT_BOTTOM = PAGE.height - 66;
const INK = '#0b0f1a';
const MUTED = '#5b6475';
const RULE = '#d9dee7';
const BAND = '#f3f5f9';
const ACCENT = '#2563eb';
const ACCENT_TINT = '#eef4ff';

function amount(value, currency, lang) {
  if (value === null || value === undefined) return '—';
  return formatAmount(parseMicros(value), currency, lang);
}

function formatTimestamp(iso) {
  const d = new Date(iso);
  return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)} UTC`;
}

class Layout {
  constructor(doc) {
    this.doc = doc;
    this.y = CONTENT_TOP;
    this.repeatHeader = null;
  }

  newPage() {
    this.doc.addPage();
    this.y = CONTENT_TOP;
    if (this.repeatHeader) this.repeatHeader();
  }

  ensure(height) {
    if (this.y + height > CONTENT_BOTTOM) this.newPage();
  }

  fit(text, width, font, size) {
    const doc = this.doc;
    doc.font(font).fontSize(size);
    let value = String(text ?? '');
    if (doc.widthOfString(value) <= width) return value;
    while (value.length > 1 && doc.widthOfString(`${value}…`) > width) value = value.slice(0, -1);
    return `${value}…`;
  }

  cell(text, x, width, { font = 'C', size = 8, color = INK, align = 'left', y = this.y, shrink = false } = {}) {
    const doc = this.doc;
    let value = String(text ?? '');
    let fontSize = size;
    doc.font(font).fontSize(fontSize);
    if (shrink) {
      // Numbers are never truncated: the font shrinks until the value fits.
      while (fontSize > 5 && doc.widthOfString(value) > width) { fontSize -= 0.25; doc.fontSize(fontSize); }
    } else {
      value = this.fit(value, width, font, fontSize);
    }
    doc.fillColor(color).text(value, x, y, { width, align, lineBreak: false });
  }

  paragraph(text, { font = 'R', size = 8.5, color = INK, gap = 4, width = CONTENT_WIDTH, x = MARGIN } = {}) {
    const doc = this.doc;
    doc.font(font).fontSize(size);
    const height = doc.heightOfString(text, { width, lineGap: 1.5 });
    this.ensure(height + gap);
    doc.fillColor(color).text(text, x, this.y, { width, lineGap: 1.5 });
    this.y += height + gap;
  }

  heading(text, { size = 11, before = 14, keepWith = 40 } = {}) {
    this.y += before;
    this.ensure(size + 8 + keepWith);
    this.doc.font('B').fontSize(size).fillColor(INK).text(text, MARGIN, this.y, { width: CONTENT_WIDTH, lineBreak: false });
    this.y += size + 7;
  }

  rule(color = RULE, width = 0.6) {
    this.doc.moveTo(MARGIN, this.y).lineTo(MARGIN + CONTENT_WIDTH, this.y).lineWidth(width).strokeColor(color).stroke();
  }

  /** columns: [{ label, width, align, numeric }]; rows: [{ cells: [], bold, band, sub }] */
  table(columns, rows, { rowHeight = 13, headerSize = 7.5, size = 8 } = {}) {
    const doc = this.doc;
    const drawHeader = () => {
      let x = MARGIN;
      doc.rect(MARGIN, this.y, CONTENT_WIDTH, rowHeight + 2).fill(BAND);
      for (const col of columns) {
        this.cell(col.label, x + 3, col.width - 6, { font: 'CB', size: headerSize, color: MUTED, align: col.align || 'left', y: this.y + 3.5 });
        x += col.width;
      }
      this.y += rowHeight + 4;
    };
    const previous = this.repeatHeader;
    this.ensure(rowHeight * 3);
    drawHeader();
    this.repeatHeader = () => { if (previous) previous(); drawHeader(); };
    for (const row of rows) {
      const height = row.sub ? rowHeight + 8 : rowHeight;
      this.ensure(height + (row.bold ? 4 : 0));
      if (row.bold) {
        this.y += 1;
        this.rule(INK, 0.6);
        this.y += 2;
      }
      let x = MARGIN;
      const spanWidth = row.span ? columns.slice(0, row.span).reduce((total, col) => total + col.width, 0) : 0;
      columns.forEach((col, index) => {
        if (row.span && index > 0 && index < row.span) { x += col.width; return; }
        const value = row.cells[index];
        const width = row.span && index === 0 ? spanWidth : col.width;
        this.cell(value, x + 3, width - 6, {
          font: row.bold ? 'CB' : 'C', size, align: col.align || 'left', y: this.y + 2, shrink: Boolean(col.numeric),
        });
        x += col.width;
      });
      if (row.sub) {
        this.cell(row.sub.text, MARGIN + row.sub.offset + 3, row.sub.width - 6, { font: 'C', size: 6.5, color: MUTED, y: this.y + 11.5 });
      }
      this.y += height;
      if (!row.bold) {
        doc.moveTo(MARGIN, this.y).lineTo(MARGIN + CONTENT_WIDTH, this.y).lineWidth(0.3).strokeColor(RULE).stroke();
      }
    }
    this.repeatHeader = previous;
    this.y += 4;
  }
}

function summaryBlock(layout, t, lang, L) {
  const doc = layout.doc;
  const rows = [
    [L.payoutsCount, String(t.count), false],
    [L.charges, amount(t.charges, t.currency, lang), false],
    [L.refunds, amount(t.refunds, t.currency, lang), false],
    [L.other, amount(t.other, t.currency, lang), false],
    [L.fees, amount(t.fees, t.currency, lang), false],
    [`${L.net} (${t.currency})`, amount(t.net, t.currency, lang), true],
  ];
  const width = 330;
  layout.ensure(rows.length * 15 + 10);
  for (const [label, value, bold] of rows) {
    if (bold) {
      layout.y += 2;
      doc.moveTo(MARGIN, layout.y).lineTo(MARGIN + width, layout.y).lineWidth(0.8).strokeColor(INK).stroke();
      layout.y += 4;
    }
    layout.cell(label, MARGIN, width - 120, { font: bold ? 'B' : 'R', size: bold ? 9.5 : 9 });
    layout.cell(value, MARGIN + width - 120, 120, { font: bold ? 'B' : 'R', size: bold ? 9.5 : 9, align: 'right', shrink: true });
    layout.y += bold ? 16 : 14.5;
  }
}

function verifiedBox(layout, count, L) {
  const doc = layout.doc;
  const text = L.verified(count);
  doc.font('R').fontSize(8.5);
  const textHeight = doc.heightOfString(text, { width: CONTENT_WIDTH - 24, lineGap: 1.5 });
  const height = textHeight + 28;
  layout.ensure(height + 6);
  doc.rect(MARGIN, layout.y, CONTENT_WIDTH, height).fillAndStroke(ACCENT_TINT, ACCENT);
  doc.font('B').fontSize(9.5).fillColor(ACCENT).text(`✓  ${L.verifiedTitle}`, MARGIN + 12, layout.y + 8, { lineBreak: false });
  doc.font('R').fontSize(8.5).fillColor(INK).text(text, MARGIN + 12, layout.y + 22, { width: CONTENT_WIDTH - 24, lineGap: 1.5 });
  layout.y += height + 6;
}

function drawChrome(doc, report, L) {
  const c = report.content;
  const range = doc.bufferedPageRange();
  const company = c.company;
  const idLine = [company.org_number ? `${L.orgNo} ${company.org_number}` : null, company.vat_number ? `${L.vatNo} ${company.vat_number}` : null].filter(Boolean).join('     ');
  const address = (company.address_lines || []).filter(Boolean).concat(company.country ? [company.country] : []).join(', ');
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the footer must not open a page
    const right = { width: 200, align: 'right', lineBreak: false };
    const left = { width: CONTENT_WIDTH - 210, lineBreak: false };
    doc.font('B').fontSize(12).fillColor(INK).text(company.legal_name, MARGIN, 36, left);
    doc.font('B').fontSize(12).fillColor(INK).text(L.documentTitle, PAGE.width - MARGIN - 200, 36, right);
    if (idLine) doc.font('R').fontSize(8.5).fillColor(INK).text(idLine, MARGIN, 54, left);
    doc.font('R').fontSize(9).fillColor(INK).text(monthName(c.period, c.language), PAGE.width - MARGIN - 200, 54, right);
    if (address) doc.font('R').fontSize(8).fillColor(MUTED).text(address, MARGIN, 67, left);
    doc.font('R').fontSize(8).fillColor(MUTED).text(`${L.reportNo} ${report.report_number}`, PAGE.width - MARGIN - 200, 67, right);
    doc.moveTo(MARGIN, 86).lineTo(PAGE.width - MARGIN, 86).lineWidth(1).strokeColor(ACCENT).stroke();

    const fy = PAGE.height - 54;
    doc.moveTo(MARGIN, fy).lineTo(PAGE.width - MARGIN, fy).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.font('C').fontSize(6.8).fillColor(MUTED).text(L.source(formatTimestamp(report.generated_at), c.store.domain), MARGIN, fy + 6, { width: CONTENT_WIDTH - 90, lineBreak: false });
    doc.font('C').fontSize(7).fillColor(MUTED).text(L.page(i + 1, range.count), PAGE.width - MARGIN - 90, fy + 6, { width: 90, align: 'right', lineBreak: false });
    const versionNote = report.version > 1 ? `   ${L.supersedes(report.version)}` : '';
    doc.font('C').fontSize(6.3).fillColor(MUTED).text(`${L.fingerprintLabel} ${report.fingerprint}${versionNote}`, MARGIN, fy + 16, { width: CONTENT_WIDTH, lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

function renderBody(layout, report, L) {
  const c = report.content;
  const lang = c.language;
  const doc = layout.doc;

  doc.font('B').fontSize(15).fillColor(INK).text(L.heading, MARGIN, layout.y, { lineBreak: false });
  layout.y += 24;
  const meta = [
    [L.period, `${c.period_first_day} – ${c.period_last_day}`],
    [L.store, `${c.store.name} (${c.store.domain})`],
    [L.timeZone, c.time_zone],
  ];
  for (const [label, value] of meta) {
    layout.cell(label, MARGIN, 80, { font: 'R', size: 8.5, color: MUTED });
    layout.cell(value, MARGIN + 80, CONTENT_WIDTH - 80, { font: 'R', size: 8.5 });
    layout.y += 12.5;
  }

  layout.heading(L.summary);
  if (c.payouts.length === 0) {
    layout.paragraph(L.noPayouts, { size: 9 });
  } else {
    c.totals.forEach((t, index) => {
      if (index > 0) layout.y += 8;
      summaryBlock(layout, t, lang, L);
    });
    layout.y += 6;
    verifiedBox(layout, c.payouts.length, L);
  }

  if (c.payouts.length > 0) {
    layout.heading(L.payoutsTitle);
    const columns = [
      { label: L.colDate, width: 60 },
      { label: L.colPayout, width: 92 },
      { label: L.colCharges, width: 72, align: 'right', numeric: true },
      { label: L.colRefunds, width: 66, align: 'right', numeric: true },
      { label: L.colOther, width: 60, align: 'right', numeric: true },
      { label: L.colFees, width: 66, align: 'right', numeric: true },
      { label: `${L.colNet}`, width: CONTENT_WIDTH - 416, align: 'right', numeric: true },
    ];
    const rows = c.payouts.map((p) => ({
      cells: [p.date, p.id, amount(p.totals.charges, p.currency, lang), amount(p.totals.refunds, p.currency, lang), amount(p.totals.other, p.currency, lang), amount(p.totals.fees, p.currency, lang), `${amount(p.amount, p.currency, lang)}`],
      sub: p.bank_reference ? { text: `${L.bankRef} ${p.bank_reference}`, offset: 60, width: 300 } : null,
    }));
    for (const t of c.totals) {
      rows.push({ bold: true, span: 2, cells: [`${L.total} ${t.currency}`, '', amount(t.charges, t.currency, lang), amount(t.refunds, t.currency, lang), amount(t.other, t.currency, lang), amount(t.fees, t.currency, lang), amount(t.net, t.currency, lang)] });
    }
    layout.table(columns, rows);
  }

  if (c.excluded_payouts.length > 0) {
    layout.heading(L.excludedTitle);
    layout.paragraph(L.excludedNote, { size: 8, color: MUTED });
    layout.table([
      { label: L.colDate, width: 80 },
      { label: L.colPayout, width: 140 },
      { label: 'Status', width: 120 },
      { label: L.colAmount, width: CONTENT_WIDTH - 340, align: 'right', numeric: true },
    ], c.excluded_payouts.map((p) => ({ cells: [p.date, p.id, statusLabel(p.status, lang), p.amount === null ? '—' : `${amount(p.amount, p.currency, lang)} ${p.currency}`] })));
  }

  if (c.year_end) {
    const ye = c.year_end;
    layout.heading(L.yearEndTitle(monthName(c.period, lang), c.period_last_day));
    layout.paragraph(L.yearEndNote, { size: 8, color: MUTED });
    if (ye.transactions.length === 0) {
      layout.paragraph(L.yearEndNone, { size: 8.5 });
    } else {
      const rows = ye.transactions.map((tx) => ({
        cells: [tx.date, typeLabel(tx.type, lang), tx.order || '—', amount(tx.amount, tx.currency, lang), amount(tx.fee, tx.currency, lang), amount(tx.net, tx.currency, lang),
          tx.payout_id && tx.payout_date ? `${tx.payout_date} · ${tx.payout_id}` : tx.payout_id ? `${statusLabel(tx.payout_status, lang)} · ${tx.payout_id}` : L.notYetPaid],
      }));
      for (const t of ye.totals) {
        rows.push({ bold: true, span: 3, cells: [`${L.total} ${t.currency} (${t.count})`, '', '', amount(sumGross(t), t.currency, lang), amount(t.fees, t.currency, lang), amount(t.net, t.currency, lang), ''] });
      }
      layout.table([
        { label: L.colDate, width: 56 },
        { label: L.colType, width: 70 },
        { label: L.colOrder, width: 52 },
        { label: L.colAmount, width: 66, align: 'right', numeric: true },
        { label: L.colFee, width: 54, align: 'right', numeric: true },
        { label: L.colNetShort, width: 66, align: 'right', numeric: true },
        { label: L.colPaidOut, width: CONTENT_WIDTH - 364 },
      ], rows);
    }
  }

  layout.heading(L.notesTitle);
  for (const note of L.notes(c.time_zone)) layout.paragraph(`•  ${note}`, { size: 8, color: INK, gap: 3 });

  if (c.payouts.length > 0) {
    layout.newPage();
    doc.font('B').fontSize(13).fillColor(INK).text(L.detailTitle, MARGIN, layout.y, { lineBreak: false });
    layout.y += 20;
    for (const p of c.payouts) {
      layout.ensure(70);
      doc.rect(MARGIN, layout.y, CONTENT_WIDTH, 17).fill(ACCENT_TINT);
      layout.cell(L.payoutLine(p.id, p.date, amount(p.amount, p.currency, lang), p.currency), MARGIN + 6, CONTENT_WIDTH - 12, { font: 'B', size: 8.5, y: layout.y + 4.5 });
      layout.y += 21;
      const rows = p.transactions.map((tx) => ({
        cells: [tx.date, typeLabel(tx.type, lang), tx.order || (tx.adjustment_reason ? tx.adjustment_reason : '—'), amount(tx.amount, p.currency, lang), amount(tx.fee, p.currency, lang), amount(tx.net, p.currency, lang)],
      }));
      layout.repeatHeader = () => {
        layout.cell(`${L.payoutLine(p.id, p.date, amount(p.amount, p.currency, lang), p.currency)}  ${L.continued}`, MARGIN + 3, CONTENT_WIDTH - 6, { font: 'CB', size: 7.5, color: MUTED });
        layout.y += 13;
      };
      rows.push({ bold: true, span: 3, cells: [`✓ ${L.detailTotal(p.transactions.length)}`, '', '', amount(sumGross(p.totals), p.currency, lang), amount(p.totals.fees, p.currency, lang), amount(p.totals.net, p.currency, lang)] });
      layout.table([
        { label: L.colDate, width: 64 },
        { label: L.colType, width: 110 },
        { label: L.colOrder, width: CONTENT_WIDTH - 424 },
        { label: L.colAmount, width: 86, align: 'right', numeric: true },
        { label: L.colFee, width: 76, align: 'right', numeric: true },
        { label: L.colNetShort, width: 88, align: 'right', numeric: true },
      ], rows);
      layout.repeatHeader = null;
      layout.y += 8;
    }
  }
}

function sumGross(t) {
  return toDecimalString(parseMicros(t.charges) + parseMicros(t.refunds) + parseMicros(t.other), t.currency);
}

/**
 * report = { content, fingerprint, report_number, version, generated_at }
 * Resolves to a Buffer. The same report always renders the same text.
 */
function renderPayoutReportPdf(report) {
  const L = labels(report.content.language);
  return new Promise((resolve, reject) => {
    const generated = new Date(report.generated_at);
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: CONTENT_TOP, bottom: 40, left: MARGIN, right: MARGIN },
      bufferPages: true,
      autoFirstPage: true,
      info: {
        Title: `${L.documentTitle} ${report.report_number}`,
        Author: report.content.company.legal_name,
        Subject: `${L.heading} ${report.content.period}`,
        Creator: 'Revluma',
        Producer: 'Revluma payout reports',
        CreationDate: generated,
        ModDate: generated,
      },
    });
    for (const [name, file] of Object.entries(FONTS)) doc.registerFont(name, file);
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    try {
      const layout = new Layout(doc);
      renderBody(layout, report, L);
      drawChrome(doc, report, L);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

module.exports = { renderPayoutReportPdf, _private: { sumGross } };

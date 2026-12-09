'use strict';

// Renders an issued payout report to PDF. The renderer only lays out the
// frozen report content; it never computes or rounds money. Totals printed
// here are the builder's exact sums, formatted for the reader.

const path = require('path');
const PDFDocument = require('pdfkit');
const { buildReportDocument } = require('./document');
const { cellText, moneyText } = require('./format');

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

function scaleColumns(columns) {
  const total = columns.reduce((sum, col) => sum + col.weight, 0);
  let used = 0;
  return columns.map((col, index) => {
    const width = index === columns.length - 1 ? CONTENT_WIDTH - used : Math.round((col.weight / total) * CONTENT_WIDTH * 100) / 100;
    used += width;
    return { ...col, width };
  });
}

function tableRows(rows, lang, { bold = false } = {}) {
  return rows.map((row) => ({
    cells: row.cells.map((cell) => cellText(cell, lang)),
    numeric: row.cells.map((cell) => cell.t === 'money' || cell.t === 'int'),
    bold,
    span: row.span,
    sub: row.note ? { text: row.note, offset: 0, width: 300 } : null,
  }));
}

function drawTable(layout, columns, rows, totals, lang) {
  const scaled = scaleColumns(columns);
  const body = tableRows(rows, lang);
  for (const row of body) if (row.sub) row.sub.offset = scaled[0].width;
  layout.table(scaled.map((col) => ({ ...col, numeric: col.align === 'right' })), [...body, ...tableRows(totals || [], lang, { bold: true })]);
}

function summaryBlock(layout, summary, lang) {
  const doc = layout.doc;
  const width = 330;
  layout.ensure(summary.rows.length * 15 + 10);
  for (const row of summary.rows) {
    const bold = Boolean(row.total);
    if (bold) {
      layout.y += 2;
      doc.moveTo(MARGIN, layout.y).lineTo(MARGIN + width, layout.y).lineWidth(0.8).strokeColor(INK).stroke();
      layout.y += 4;
    }
    layout.cell(row.label, MARGIN, width - 120, { font: bold ? 'B' : 'R', size: bold ? 9.5 : 9 });
    layout.cell(cellText(row.cell, lang), MARGIN + width - 120, 120, { font: bold ? 'B' : 'R', size: bold ? 9.5 : 9, align: 'right', shrink: true });
    layout.y += bold ? 16 : 14.5;
  }
}

function verifiedBox(layout, verified) {
  const doc = layout.doc;
  doc.font('R').fontSize(8.5);
  const textHeight = doc.heightOfString(verified.text, { width: CONTENT_WIDTH - 24, lineGap: 1.5 });
  const height = textHeight + 28;
  layout.ensure(height + 6);
  doc.rect(MARGIN, layout.y, CONTENT_WIDTH, height).fillAndStroke(ACCENT_TINT, ACCENT);
  doc.font('B').fontSize(9.5).fillColor(ACCENT).text(`✓  ${verified.title}`, MARGIN + 12, layout.y + 8, { lineBreak: false });
  doc.font('R').fontSize(8.5).fillColor(INK).text(verified.text, MARGIN + 12, layout.y + 22, { width: CONTENT_WIDTH - 24, lineGap: 1.5 });
  layout.y += height + 6;
}

function drawChrome(doc, model) {
  const range = doc.bufferedPageRange();
  const id = model.identity;
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0; // writing inside the footer must not open a page
    const right = { width: 200, align: 'right', lineBreak: false };
    const left = { width: CONTENT_WIDTH - 210, lineBreak: false };
    doc.font('B').fontSize(12).fillColor(INK).text(id.legalName, MARGIN, 36, left);
    doc.font('B').fontSize(12).fillColor(INK).text(id.documentTitle, PAGE.width - MARGIN - 200, 36, right);
    if (id.idLine) doc.font('R').fontSize(8.5).fillColor(INK).text(id.idLine, MARGIN, 54, left);
    doc.font('R').fontSize(9).fillColor(INK).text(id.periodLabel, PAGE.width - MARGIN - 200, 54, right);
    if (id.address) doc.font('R').fontSize(8).fillColor(MUTED).text(id.address, MARGIN, 67, left);
    doc.font('R').fontSize(8).fillColor(MUTED).text(id.reportNoLine, PAGE.width - MARGIN - 200, 67, right);
    doc.moveTo(MARGIN, 86).lineTo(PAGE.width - MARGIN, 86).lineWidth(1).strokeColor(ACCENT).stroke();

    const fy = PAGE.height - 54;
    doc.moveTo(MARGIN, fy).lineTo(PAGE.width - MARGIN, fy).lineWidth(0.5).strokeColor(RULE).stroke();
    doc.font('C').fontSize(6.8).fillColor(MUTED).text(model.footer.source, MARGIN, fy + 6, { width: CONTENT_WIDTH - 90, lineBreak: false });
    doc.font('C').fontSize(7).fillColor(MUTED).text(model.L.page(i + 1, range.count), PAGE.width - MARGIN - 90, fy + 6, { width: 90, align: 'right', lineBreak: false });
    const versionNote = model.footer.versionNote ? `   ${model.footer.versionNote}` : '';
    doc.font('C').fontSize(6.3).fillColor(MUTED).text(`${model.footer.fingerprint}${versionNote}`, MARGIN, fy + 16, { width: CONTENT_WIDTH, lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}

function renderBody(layout, model) {
  const { L, lang } = model;
  const doc = layout.doc;

  doc.font('B').fontSize(15).fillColor(INK).text(model.title, MARGIN, layout.y, { lineBreak: false });
  layout.y += 24;
  const meta = model.meta.filter(([label]) => [L.period, L.store, L.timeZone].includes(label));
  for (const [label, value] of meta) {
    layout.cell(label, MARGIN, 80, { font: 'R', size: 8.5, color: MUTED });
    layout.cell(value, MARGIN + 80, CONTENT_WIDTH - 80, { font: 'R', size: 8.5 });
    layout.y += 12.5;
  }

  layout.heading(L.summary);
  if (model.noPayouts) {
    layout.paragraph(model.noPayouts, { size: 9 });
  } else {
    model.summaries.forEach((summary, index) => {
      if (index > 0) layout.y += 8;
      summaryBlock(layout, summary, lang);
    });
    layout.y += 6;
    verifiedBox(layout, model.verified);
  }

  if (model.payouts) {
    layout.heading(model.payouts.title);
    drawTable(layout, model.payouts.columns, model.payouts.rows, model.payouts.totals, lang);
  }

  if (model.excluded) {
    layout.heading(model.excluded.title);
    layout.paragraph(model.excluded.note, { size: 8, color: MUTED });
    drawTable(layout, model.excluded.columns, model.excluded.rows, [], lang);
  }

  if (model.yearEnd) {
    const ye = model.yearEnd;
    layout.heading(ye.title);
    layout.paragraph(ye.note, { size: 8, color: MUTED });
    if (ye.none) layout.paragraph(ye.none, { size: 8.5 });
    else drawTable(layout, ye.columns, ye.rows, ye.totals, lang);
  }

  layout.heading(model.notes.title);
  for (const note of model.notes.items) layout.paragraph(`•  ${note}`, { size: 8, color: INK, gap: 3 });

  if (model.details) {
    layout.newPage();
    doc.font('B').fontSize(13).fillColor(INK).text(model.details.title, MARGIN, layout.y, { lineBreak: false });
    layout.y += 20;
    for (const p of model.details.payouts) {
      const h = p.headingParts;
      const heading = L.payoutLine(h.id, h.date, moneyText(h.amount, h.currency, lang), h.currency);
      layout.ensure(70);
      doc.rect(MARGIN, layout.y, CONTENT_WIDTH, 17).fill(ACCENT_TINT);
      layout.cell(heading, MARGIN + 6, CONTENT_WIDTH - 12, { font: 'B', size: 8.5, y: layout.y + 4.5 });
      layout.y += 21;
      layout.repeatHeader = () => {
        layout.cell(`${heading}  ${p.continued}`, MARGIN + 3, CONTENT_WIDTH - 6, { font: 'CB', size: 7.5, color: MUTED });
        layout.y += 13;
      };
      drawTable(layout, model.details.columns, p.rows, [p.total], lang);
      layout.repeatHeader = null;
      layout.y += 8;
    }
  }
}

/**
 * report = { content, fingerprint, report_number, version, generated_at }
 * Resolves to a Buffer. The same report always renders the same text.
 */
function renderPayoutReportPdf(report) {
  const model = buildReportDocument(report);
  return new Promise((resolve, reject) => {
    const generated = new Date(report.generated_at);
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: CONTENT_TOP, bottom: 40, left: MARGIN, right: MARGIN },
      bufferPages: true,
      autoFirstPage: true,
      info: {
        Title: model.fileTitle,
        Author: model.identity.legalName,
        Subject: `${model.title} ${report.content.period}`,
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
      renderBody(layout, model);
      drawChrome(doc, model);
      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

module.exports = { renderPayoutReportPdf };

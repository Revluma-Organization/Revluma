'use strict';

// Word (.docx) rendering of an issued payout report. It uses real Word
// structure: named styles, a running header and footer with page fields,
// tables whose header rows repeat on every page and whose rows never split
// across pages, right-aligned figures, and document properties.

const {
  AlignmentType, BorderStyle, Document, Footer, Header, LevelFormat, Packer, PageNumber,
  Paragraph, ShadingType, Table, TableCell, TableLayoutType, TableRow, TextRun, VerticalAlign, WidthType,
} = require('docx');
const { buildReportDocument } = require('./document');
const { cellText, moneyText } = require('./format');

const FONT = 'Calibri';
const INK = '0B0F1A';
const MUTED = '5B6475';
const RULE = 'D9DEE7';
const BAND = 'F3F5F9';
const ACCENT = '2563EB';
const ACCENT_TINT = 'EEF4FF';

// A4 in twentieths of a point, 2 cm side margins.
const PAGE_WIDTH = 11906;
const PAGE_HEIGHT = 16838;
const MARGIN_SIDE = 1134;
const CONTENT = PAGE_WIDTH - 2 * MARGIN_SIDE;

const NONE = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE, insideHorizontal: NONE, insideVertical: NONE };
const CELL_MARGINS = { top: 45, bottom: 45, left: 85, right: 85 };

function run(textValue, options = {}) {
  return new TextRun({ text: textValue, font: FONT, color: options.color || INK, bold: options.bold, size: options.size || 19, italics: options.italics });
}

function para(textValue, options = {}) {
  return new Paragraph({
    alignment: options.align === 'right' ? AlignmentType.RIGHT : AlignmentType.LEFT,
    spacing: { before: options.before || 0, after: options.after ?? 0, line: options.line || 252 },
    keepNext: options.keepNext,
    children: Array.isArray(textValue) ? textValue : [run(textValue, options)],
    border: options.border,
    shading: options.shading,
    indent: options.indent,
  });
}

function heading(textValue, { size = 24, before = 280, after = 100, pageBreakBefore = false } = {}) {
  return new Paragraph({
    keepNext: true,
    keepLines: true,
    pageBreakBefore,
    spacing: { before, after },
    children: [run(textValue, { bold: true, size })],
  });
}

function columnWidths(columns) {
  const total = columns.reduce((sum, col) => sum + col.weight, 0);
  let used = 0;
  return columns.map((col, index) => {
    const width = index === columns.length - 1 ? CONTENT - used : Math.round((col.weight / total) * CONTENT);
    used += width;
    return width;
  });
}

function tableCell(children, { width, shading, borders, align, span, valign } = {}) {
  return new TableCell({
    children,
    width: width ? { size: width, type: WidthType.DXA } : undefined,
    columnSpan: span,
    margins: CELL_MARGINS,
    verticalAlign: valign || VerticalAlign.CENTER,
    shading: shading ? { type: ShadingType.CLEAR, color: 'auto', fill: shading } : undefined,
    borders: borders || { top: NONE, left: NONE, right: NONE, bottom: { style: BorderStyle.SINGLE, size: 2, color: RULE } },
  });
}

function dataTable(columns, rows, totals, lang) {
  const widths = columnWidths(columns);
  const header = new TableRow({
    tableHeader: true,
    cantSplit: true,
    children: columns.map((col, i) => tableCell([para(col.label, { bold: true, size: 16, color: MUTED, align: col.align })], {
      width: widths[i], shading: BAND, borders: { top: NONE, left: NONE, right: NONE, bottom: { style: BorderStyle.SINGLE, size: 4, color: RULE } },
    })),
  });
  const body = rows.map((row) => new TableRow({
    cantSplit: true,
    children: row.cells.map((cell, i) => {
      const children = [para(cellText(cell, lang), { size: 17, align: columns[i].align })];
      if (i === 1 && row.note) children.push(para(row.note, { size: 14, color: MUTED }));
      return tableCell(children, { width: widths[i] });
    }),
  }));
  const totalRows = (totals || []).map((row) => {
    const span = row.span || 1;
    const cells = [];
    row.cells.forEach((cell, i) => {
      if (i > 0 && i < span) return;
      const width = i === 0 ? widths.slice(0, span).reduce((a, b) => a + b, 0) : widths[i];
      cells.push(tableCell([para(cellText(cell, lang), { size: 17, bold: true, align: i === 0 ? 'left' : columns[i].align })], {
        width, span: i === 0 && span > 1 ? span : undefined,
        borders: { top: { style: BorderStyle.SINGLE, size: 8, color: INK }, left: NONE, right: NONE, bottom: NONE },
      }));
    });
    return new TableRow({ cantSplit: true, children: cells });
  });
  return new Table({
    width: { size: CONTENT, type: WidthType.DXA },
    columnWidths: widths,
    layout: TableLayoutType.FIXED,
    borders: NO_BORDERS,
    rows: [header, ...body, ...totalRows],
  });
}

function keyValueTable(pairs, { labelWidth = 1900, size = 18 } = {}) {
  return new Table({
    width: { size: CONTENT, type: WidthType.DXA },
    columnWidths: [labelWidth, CONTENT - labelWidth],
    layout: TableLayoutType.FIXED,
    borders: NO_BORDERS,
    rows: pairs.map(([label, value]) => new TableRow({
      children: [
        tableCell([para(label, { size, color: MUTED })], { width: labelWidth, borders: NO_BORDERS }),
        tableCell([para(value, { size })], { width: CONTENT - labelWidth, borders: NO_BORDERS }),
      ],
    })),
  });
}

function summaryTable(summary, lang) {
  const labelWidth = 3800;
  const valueWidth = 1900;
  return new Table({
    width: { size: labelWidth + valueWidth, type: WidthType.DXA },
    columnWidths: [labelWidth, valueWidth],
    layout: TableLayoutType.FIXED,
    borders: NO_BORDERS,
    rows: summary.rows.map((row) => {
      const borders = row.total
        ? { top: { style: BorderStyle.SINGLE, size: 8, color: INK }, bottom: NONE, left: NONE, right: NONE }
        : NO_BORDERS;
      return new TableRow({
        cantSplit: true,
        children: [
          tableCell([para(row.label, { size: row.total ? 20 : 19, bold: row.total })], { width: labelWidth, borders }),
          tableCell([para(cellText(row.cell, lang), { size: row.total ? 20 : 19, bold: row.total, align: 'right' })], { width: valueWidth, borders }),
        ],
      });
    }),
  });
}

function calloutTable(title, body) {
  const border = { style: BorderStyle.SINGLE, size: 6, color: ACCENT };
  return new Table({
    width: { size: CONTENT, type: WidthType.DXA },
    columnWidths: [CONTENT],
    layout: TableLayoutType.FIXED,
    rows: [new TableRow({
      cantSplit: true,
      children: [new TableCell({
        width: { size: CONTENT, type: WidthType.DXA },
        margins: { top: 120, bottom: 120, left: 180, right: 180 },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: ACCENT_TINT },
        borders: { top: border, bottom: border, left: border, right: border },
        children: [
          para(`✓  ${title}`, { bold: true, size: 20, color: ACCENT, after: 60 }),
          para(body, { size: 18 }),
        ],
      })],
    })],
  });
}

function pageHeader(model) {
  const id = model.identity;
  const left = CONTENT - 3600;
  const right = 3600;
  const leftChildren = [para(id.legalName, { bold: true, size: 24, after: 40 })];
  if (id.idLine) leftChildren.push(para(id.idLine.replace(/\s{2,}/g, '    '), { size: 17 }));
  if (id.address) leftChildren.push(para(id.address, { size: 16, color: MUTED }));
  return new Header({
    children: [
      new Table({
        width: { size: CONTENT, type: WidthType.DXA },
        columnWidths: [left, right],
        layout: TableLayoutType.FIXED,
        borders: NO_BORDERS,
        rows: [new TableRow({
          children: [
            tableCell(leftChildren, { width: left, borders: NO_BORDERS, valign: VerticalAlign.TOP }),
            tableCell([
              para(id.documentTitle, { bold: true, size: 24, align: 'right', after: 40 }),
              para(id.periodLabel, { size: 18, align: 'right' }),
              para(id.reportNoLine, { size: 16, color: MUTED, align: 'right' }),
            ], { width: right, borders: NO_BORDERS, valign: VerticalAlign.TOP }),
          ],
        })],
      }),
      new Paragraph({ spacing: { before: 60, after: 0 }, border: { bottom: { style: BorderStyle.SINGLE, size: 8, color: ACCENT, space: 1 } }, children: [] }),
    ],
  });
}

function pageFooter(model) {
  const pageText = model.lang === 'sv' ? ['Sida ', ' av '] : ['Page ', ' of '];
  const small = { font: FONT, size: 13, color: MUTED };
  return new Footer({
    children: [
      new Paragraph({ border: { top: { style: BorderStyle.SINGLE, size: 4, color: RULE, space: 4 } }, children: [] }),
      new Table({
        width: { size: CONTENT, type: WidthType.DXA },
        columnWidths: [CONTENT - 1500, 1500],
        layout: TableLayoutType.FIXED,
        borders: NO_BORDERS,
        rows: [new TableRow({
          children: [
            tableCell([
              para(model.footer.source, { size: 13, color: MUTED }),
              para(`${model.footer.fingerprint}${model.footer.versionNote ? `   ${model.footer.versionNote}` : ''}`, { size: 12, color: MUTED }),
            ], { width: CONTENT - 1500, borders: NO_BORDERS, valign: VerticalAlign.TOP }),
            tableCell([new Paragraph({
              alignment: AlignmentType.RIGHT,
              children: [
                new TextRun({ ...small, text: pageText[0] }),
                new TextRun({ ...small, children: [PageNumber.CURRENT] }),
                new TextRun({ ...small, text: pageText[1] }),
                new TextRun({ ...small, children: [PageNumber.TOTAL_PAGES] }),
              ],
            })], { width: 1500, borders: NO_BORDERS, valign: VerticalAlign.TOP }),
          ],
        })],
      }),
    ],
  });
}

function spacer(after = 120) {
  return new Paragraph({ spacing: { before: 0, after }, children: [] });
}

function body(model) {
  const { L, lang } = model;
  const out = [];
  out.push(new Paragraph({ spacing: { after: 160 }, children: [run(model.title, { bold: true, size: 32 })] }));
  out.push(keyValueTable(model.meta.filter(([label]) => [L.period, L.store, L.timeZone].includes(label))));

  out.push(heading(L.summary));
  if (model.noPayouts) {
    out.push(para(model.noPayouts));
  } else {
    model.summaries.forEach((summary, index) => {
      if (index > 0) out.push(spacer(160));
      out.push(summaryTable(summary, lang));
    });
    out.push(spacer(200));
    out.push(calloutTable(model.verified.title, model.verified.text));
  }

  if (model.payouts) {
    out.push(heading(model.payouts.title));
    out.push(dataTable(model.payouts.columns, model.payouts.rows, model.payouts.totals, lang));
  }
  if (model.excluded) {
    out.push(heading(model.excluded.title));
    out.push(para(model.excluded.note, { size: 17, color: MUTED, after: 100 }));
    out.push(dataTable(model.excluded.columns, model.excluded.rows, [], lang));
  }
  if (model.yearEnd) {
    const ye = model.yearEnd;
    out.push(heading(ye.title));
    out.push(para(ye.note, { size: 17, color: MUTED, after: 100 }));
    out.push(ye.none ? para(ye.none) : dataTable(ye.columns, ye.rows, ye.totals, lang));
  }

  out.push(heading(model.notes.title));
  for (const note of model.notes.items) {
    out.push(new Paragraph({ numbering: { reference: 'payout-bullets', level: 0 }, spacing: { after: 60, line: 252 }, children: [run(note, { size: 17 })] }));
  }

  if (model.details) {
    out.push(heading(model.details.title, { size: 28, before: 0, after: 160, pageBreakBefore: true }));
    model.details.payouts.forEach((p, index) => {
      const h = p.headingParts;
      out.push(new Paragraph({
        keepNext: true,
        spacing: { before: index === 0 ? 0 : 280, after: 80 },
        shading: { type: ShadingType.CLEAR, color: 'auto', fill: ACCENT_TINT },
        border: { left: { style: BorderStyle.SINGLE, size: 18, color: ACCENT, space: 6 } },
        children: [run(L.payoutLine(h.id, h.date, moneyText(h.amount, h.currency, lang), h.currency), { bold: true, size: 18 })],
      }));
      out.push(dataTable(model.details.columns, p.rows, [p.total], lang));
    });
  }
  return out;
}

/** Resolves to a Buffer holding the .docx file. */
async function renderPayoutReportDocx(report) {
  const model = buildReportDocument(report);
  const document = new Document({
    creator: 'Revluma',
    title: model.fileTitle,
    subject: `${model.title} ${report.content.period}`,
    description: model.footer.fingerprint,
    lastModifiedBy: 'Revluma',
    styles: {
      default: { document: { run: { font: FONT, size: 19, color: INK }, paragraph: { spacing: { line: 252 } } } },
    },
    numbering: {
      config: [{
        reference: 'payout-bullets',
        levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360, hanging: 240 } } } }],
      }],
    },
    sections: [{
      properties: {
        page: {
          size: { width: PAGE_WIDTH, height: PAGE_HEIGHT },
          margin: { top: 1900, bottom: 1300, left: MARGIN_SIDE, right: MARGIN_SIDE, header: 560, footer: 420 },
        },
      },
      headers: { default: pageHeader(model) },
      footers: { default: pageFooter(model) },
      children: body(model),
    }],
  });
  return Packer.toBuffer(document);
}

module.exports = { renderPayoutReportDocx };

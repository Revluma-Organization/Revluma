'use strict';

// Excel (.xlsx) rendering of an issued payout report. Figures are real
// numbers with number formats (so they sum and filter), dates are real
// dates, every table has a frozen, filterable header row, and every sheet is
// set up to print on A4 with the company and page numbers in the margins.
//
// Accuracy: an amount is written as a number only when the number reads back
// as exactly the same decimal string the report holds; otherwise it is
// written as text, so a figure is never silently changed. Totals are the
// report's own exact totals, not spreadsheet arithmetic.

const ExcelJS = require('exceljs');
const { buildReportDocument } = require('./document');
const { cellText } = require('./format');

const FONT = 'Calibri';
const INK = 'FF0B0F1A';
const MUTED = 'FF5B6475';
const RULE = 'FFD9DEE7';
const BAND = 'FFF3F5F9';
const ACCENT = 'FF2563EB';
const ACCENT_TINT = 'FFEEF4FF';
const DATE_FORMAT = 'yyyy-mm-dd';
const HEADER_ROW = 4;

function decimalsOf(value) {
  const dot = value.indexOf('.');
  return dot === -1 ? 0 : value.length - dot - 1;
}

function moneyFormat(decimals) {
  const base = decimals > 0 ? `#,##0.${'0'.repeat(decimals)}` : '#,##0';
  return `${base};-${base};${base}`;
}

/** Number when it round-trips to the identical string, otherwise null. */
function exactNumber(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n.toFixed(decimalsOf(value)) === value ? n : null;
}

function writeCell(target, cell, lang) {
  if (!cell || cell.t === 'empty') return;
  if (cell.t === 'money') {
    const n = exactNumber(cell.v);
    if (n === null) {
      target.value = cell.v;
      target.alignment = { horizontal: 'right' };
    } else {
      target.value = n;
      target.numFmt = moneyFormat(decimalsOf(cell.v));
    }
    return;
  }
  if (cell.t === 'int') {
    target.value = cell.v;
    target.numFmt = '0';
    return;
  }
  if (cell.t === 'date') {
    const [y, m, d] = cell.v.split('-').map(Number);
    target.value = new Date(Date.UTC(y, m - 1, d));
    target.numFmt = DATE_FORMAT;
    target.alignment = { horizontal: 'left' };
    return;
  }
  target.value = cellText(cell, lang);
}

function displayLength(cell, lang) {
  if (!cell || cell.t === 'empty') return 0;
  if (cell.t === 'date') return 10;
  return cellText(cell, lang).length + (cell.t === 'money' ? 1 : 0);
}

function setupSheet(sheet, model, { landscape = false } = {}) {
  const id = model.identity;
  const esc = (s) => String(s).replace(/&/g, '&&');
  sheet.properties.defaultRowHeight = 16;
  sheet.pageSetup = {
    paperSize: 9,
    orientation: landscape ? 'landscape' : 'portrait',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: { left: 0.6, right: 0.6, top: 0.9, bottom: 0.8, header: 0.35, footer: 0.35 },
  };
  sheet.headerFooter = {
    oddHeader: `&L&"${FONT},Bold"&10${esc(id.legalName)}${id.idLine ? `&"${FONT},Regular"&8\n${esc(id.idLine.replace(/\s{2,}/g, '    '))}` : ''}&R&"${FONT},Bold"&10${esc(id.documentTitle)}&"${FONT},Regular"&8\n${esc(id.periodLabel)} · ${esc(id.reportNo)}`,
    oddFooter: `&L&"${FONT},Regular"&7${esc(model.footer.fingerprint)}&R&"${FONT},Regular"&8${model.lang === 'sv' ? 'Sida &P av &N' : 'Page &P of &N'}`,
  };
}

function titleBlock(sheet, model, title, width) {
  const id = model.identity;
  sheet.mergeCells(1, 1, 1, width);
  const first = sheet.getCell(1, 1);
  first.value = title;
  first.font = { name: FONT, size: 14, bold: true, color: { argb: INK } };
  sheet.getRow(1).height = 22;
  sheet.mergeCells(2, 1, 2, width);
  const second = sheet.getCell(2, 1);
  second.value = [id.legalName, id.periodLabel, id.reportNoLine].join('  ·  ');
  second.font = { name: FONT, size: 10, color: { argb: MUTED } };
}

/** Writes a header row, the data rows and the total rows. Returns the last row number. */
function writeTable(sheet, model, table, { totals = [], startRow = HEADER_ROW, extraColumn = null } = {}) {
  const { lang } = model;
  const columns = extraColumn ? [...table.columns, extraColumn.column] : table.columns;
  const header = sheet.getRow(startRow);
  columns.forEach((col, i) => {
    const cell = header.getCell(i + 1);
    cell.value = col.label;
    cell.font = { name: FONT, size: 10, bold: true, color: { argb: INK } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BAND } };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF9AA3B2' } } };
    cell.alignment = { horizontal: col.align === 'right' ? 'right' : 'left', vertical: 'middle', wrapText: true };
  });
  header.height = 20;

  const widths = columns.map((col) => Math.max(col.label.length + 2, 8));
  let r = startRow;
  for (const row of table.rows) {
    r += 1;
    const excelRow = sheet.getRow(r);
    const cells = extraColumn ? [...row.cells, extraColumn.value(row)] : row.cells;
    cells.forEach((cell, i) => {
      const target = excelRow.getCell(i + 1);
      writeCell(target, cell, lang);
      target.font = { name: FONT, size: 10, color: { argb: INK } };
      target.border = { bottom: { style: 'hair', color: { argb: RULE } } };
      widths[i] = Math.max(widths[i], displayLength(cell, lang) + 2);
    });
  }
  const lastDataRow = r;

  for (const total of totals) {
    r += 1;
    const excelRow = sheet.getRow(r);
    const cells = extraColumn ? [...total.cells, { t: 'empty' }] : total.cells;
    cells.forEach((cell, i) => {
      const target = excelRow.getCell(i + 1);
      writeCell(target, cell, lang);
      target.font = { name: FONT, size: 10, bold: true, color: { argb: INK } };
      target.border = { top: { style: 'thin', color: { argb: INK } }, bottom: { style: 'double', color: { argb: INK } } };
      if (i > 0) widths[i] = Math.max(widths[i], displayLength(cell, lang) + 2);
    });
  }

  columns.forEach((col, i) => { sheet.getColumn(i + 1).width = Math.min(Math.max(widths[i], 9), 46); });
  if (table.rows.length > 0) {
    sheet.autoFilter = { from: { row: startRow, column: 1 }, to: { row: lastDataRow, column: columns.length } };
  }
  sheet.views = [{ state: 'frozen', xSplit: 0, ySplit: startRow, topLeftCell: `A${startRow + 1}`, activeCell: `A${startRow + 1}`, showGridLines: false }];
  sheet.pageSetup.printTitlesRow = `${startRow}:${startRow}`;
  return r;
}

function summarySheet(workbook, model) {
  const { L, lang } = model;
  const sheet = workbook.addWorksheet(L.sheetSummary, { properties: { tabColor: { argb: ACCENT } } });
  setupSheet(sheet, model);
  sheet.getColumn(1).width = 34;
  sheet.getColumn(2).width = 22;
  sheet.getColumn(3).width = 40;

  const id = model.identity;
  sheet.getCell('A1').value = id.legalName;
  sheet.getCell('A1').font = { name: FONT, size: 16, bold: true, color: { argb: INK } };
  sheet.getRow(1).height = 24;
  sheet.getCell('A2').value = `${model.title} · ${id.periodLabel}`;
  sheet.getCell('A2').font = { name: FONT, size: 12, color: { argb: ACCENT } };
  sheet.getRow(3).height = 6;
  sheet.mergeCells('A3:C3');
  sheet.getCell('A3').border = { bottom: { style: 'medium', color: { argb: ACCENT } } };

  let r = 4;
  for (const [label, value] of model.meta) {
    r += 1;
    const a = sheet.getCell(r, 1);
    a.value = label;
    a.font = { name: FONT, size: 10, color: { argb: MUTED } };
    sheet.mergeCells(r, 2, r, 3);
    const b = sheet.getCell(r, 2);
    b.value = value;
    b.font = { name: FONT, size: 10, color: { argb: INK } };
    b.alignment = { horizontal: 'left', wrapText: true };
  }

  r += 2;
  const head = sheet.getCell(r, 1);
  head.value = L.summary;
  head.font = { name: FONT, size: 12, bold: true, color: { argb: INK } };

  if (model.noPayouts) {
    r += 1;
    sheet.getCell(r, 1).value = model.noPayouts;
  }
  for (const summary of model.summaries) {
    r += 1;
    for (const row of summary.rows) {
      r += 1;
      const a = sheet.getCell(r, 1);
      a.value = row.label;
      a.font = { name: FONT, size: 10, bold: Boolean(row.total), color: { argb: INK } };
      const b = sheet.getCell(r, 2);
      writeCell(b, row.cell, lang);
      b.font = { name: FONT, size: 10, bold: Boolean(row.total), color: { argb: INK } };
      if (row.total) {
        const line = { top: { style: 'thin', color: { argb: INK } }, bottom: { style: 'double', color: { argb: INK } } };
        a.border = line;
        b.border = line;
      }
    }
  }

  if (model.verified) {
    r += 2;
    sheet.mergeCells(r, 1, r, 3);
    const t = sheet.getCell(r, 1);
    t.value = `✓  ${model.verified.title}`;
    t.font = { name: FONT, size: 11, bold: true, color: { argb: ACCENT } };
    t.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ACCENT_TINT } };
    r += 1;
    sheet.mergeCells(r, 1, r, 3);
    const v = sheet.getCell(r, 1);
    v.value = model.verified.text;
    v.font = { name: FONT, size: 10, color: { argb: INK } };
    v.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ACCENT_TINT } };
    v.alignment = { wrapText: true, vertical: 'top' };
    sheet.getRow(r).height = 30;
  }

  r += 2;
  const notesHead = sheet.getCell(r, 1);
  notesHead.value = model.notes.title;
  notesHead.font = { name: FONT, size: 12, bold: true, color: { argb: INK } };
  for (const note of model.notes.items) {
    r += 1;
    sheet.mergeCells(r, 1, r, 3);
    const n = sheet.getCell(r, 1);
    n.value = `•  ${note}`;
    n.font = { name: FONT, size: 9, color: { argb: INK } };
    n.alignment = { wrapText: true, vertical: 'top' };
    sheet.getRow(r).height = Math.max(15, Math.ceil(note.length / 95) * 13);
  }

  r += 2;
  sheet.mergeCells(r, 1, r, 3);
  const source = sheet.getCell(r, 1);
  source.value = model.footer.source;
  source.font = { name: FONT, size: 8, color: { argb: MUTED } };
  r += 1;
  sheet.mergeCells(r, 1, r, 3);
  const fp = sheet.getCell(r, 1);
  fp.value = model.footer.versionNote ? `${model.footer.fingerprint}   ${model.footer.versionNote}` : model.footer.fingerprint;
  fp.font = { name: FONT, size: 8, color: { argb: MUTED } };
  fp.alignment = { wrapText: true };
  sheet.views = [{ showGridLines: false }];
}

/** Resolves to a Buffer holding the .xlsx file. */
async function renderPayoutReportXlsx(report) {
  const model = buildReportDocument(report);
  const { L } = model;
  const generated = new Date(report.generated_at);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Revluma';
  workbook.lastModifiedBy = 'Revluma';
  workbook.company = model.identity.legalName;
  workbook.title = model.fileTitle;
  workbook.subject = `${model.title} ${report.content.period}`;
  workbook.description = model.footer.fingerprint;
  workbook.created = generated;
  workbook.modified = generated;
  workbook.calcProperties = { fullCalcOnLoad: false };

  summarySheet(workbook, model);

  if (model.payouts) {
    const sheet = workbook.addWorksheet(L.sheetPayouts);
    setupSheet(sheet, model, { landscape: true });
    const width = model.payouts.columns.length + 1;
    titleBlock(sheet, model, model.payouts.title, width);
    writeTable(sheet, model, model.payouts, {
      totals: model.payouts.totals,
      extraColumn: { column: { label: L.bankRef.replace(/\.$/, '') }, value: (row) => (row.bankReference ? { t: 'text', v: row.bankReference } : { t: 'empty' }) },
    });

    const tx = workbook.addWorksheet(L.sheetTransactions);
    setupSheet(tx, model, { landscape: true });
    titleBlock(tx, model, model.details.title, model.transactions.columns.length);
    writeTable(tx, model, model.transactions, { totals: model.transactions.totals });
  }

  if (model.yearEnd) {
    const ye = model.yearEnd;
    const sheet = workbook.addWorksheet(L.sheetYearEnd);
    setupSheet(sheet, model, { landscape: true });
    titleBlock(sheet, model, ye.title, ye.columns.length);
    if (ye.none) {
      sheet.getCell(HEADER_ROW, 1).value = ye.none;
      sheet.views = [{ showGridLines: false }];
    } else {
      writeTable(sheet, model, ye, { totals: ye.totals });
    }
  }

  if (model.excluded) {
    const sheet = workbook.addWorksheet(L.sheetExcluded);
    setupSheet(sheet, model);
    titleBlock(sheet, model, model.excluded.title, model.excluded.columns.length);
    const last = writeTable(sheet, model, model.excluded);
    sheet.mergeCells(last + 2, 1, last + 2, model.excluded.columns.length);
    const note = sheet.getCell(last + 2, 1);
    note.value = model.excluded.note;
    note.font = { name: FONT, size: 9, color: { argb: MUTED } };
    note.alignment = { wrapText: true, vertical: 'top' };
    sheet.getRow(last + 2).height = 30;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

module.exports = { renderPayoutReportXlsx, _private: { exactNumber, moneyFormat } };

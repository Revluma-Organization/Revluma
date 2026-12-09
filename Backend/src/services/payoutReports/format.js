'use strict';

// Text form of a document cell for the PDF and Word renderers. Money keeps
// every digit the report holds (formatAmount never rounds).

const { parseMicros, formatAmount } = require('./money');

function cellText(cell, lang) {
  if (!cell || cell.t === 'empty') return '';
  if (cell.t === 'money') return formatAmount(parseMicros(cell.v), cell.currency, lang);
  if (cell.t === 'int') return String(cell.v);
  return String(cell.v);
}

function moneyText(value, currency, lang) {
  return formatAmount(parseMicros(value), currency, lang);
}

module.exports = { cellText, moneyText };

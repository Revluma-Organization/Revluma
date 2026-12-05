'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { formatMoney, currencySymbol, CURRENCY_SYMBOLS } = require('../currencyFormat');

test('money uses the store currency sign, never an assumed dollar', () => {
  assert.equal(formatMoney(12500, 'NGN'), '₦12,500.00');
  assert.equal(formatMoney(642.3, 'USD'), '$642.30');
  assert.equal(formatMoney(-3.1, 'EUR'), '-€3.10');
  assert.equal(formatMoney('30.31', 'gbp'), '£30.31');
  assert.equal(formatMoney(1234.5, 'CAD'), 'CA$1,234.50');
  assert.equal(formatMoney(1234.5, 'GHS'), 'GH₵1,234.50');
  assert.equal(formatMoney(1234.5, 'ZAR'), 'R 1,234.50');
  assert.equal(formatMoney(1250, 'KES'), 'KES 1,250.00');
  assert.equal(formatMoney(40, 'SGD'), 'SGD 40.00', 'a bare $ would read as US dollars');
  assert.equal(formatMoney(1234.5, 'JPY'), '¥1,235');
  assert.equal(formatMoney(1234.5, 'NGN', { fractionDigits: 0 }), '₦1,235');
  assert.equal(formatMoney(-0.001, 'USD'), '$0.00');
});

test('no currency means no sign: null instead of a guessed USD', () => {
  assert.equal(formatMoney(10, null), null);
  assert.equal(formatMoney(10, ''), null);
  assert.equal(formatMoney(10, 'dollars'), null);
  assert.equal(formatMoney(Number.NaN, 'USD'), null);
  assert.equal(currencySymbol(undefined), null);
  assert.equal(currencySymbol('NGN'), '₦');
});

test('the sign table matches the frontend and Python mirrors', () => {
  const root = path.resolve(__dirname, '../../../..');
  const entries = Object.entries(CURRENCY_SYMBOLS);
  const ts = fs.readFileSync(path.join(root, 'Frontend/Dashboard/src/lib/currency.ts'), 'utf8');
  const py = fs.readFileSync(path.join(root, 'python/src/intelligence/currency_format.py'), 'utf8');
  for (const [code, symbol] of entries) {
    const pair = `"${code}": ${JSON.stringify(symbol)}`;
    assert.ok(ts.includes(pair), `frontend table missing ${pair}`);
    assert.ok(py.includes(pair), `python table missing ${pair}`);
  }
  const count = (text) => (text.match(/"[A-Z]{3}": "/g) || []).length;
  assert.equal(count(ts), entries.length);
  assert.equal(count(py), entries.length);
});

'use strict';

// Every Order / AbandonedCheckout / ShippingLine field Revluma selects must
// exist in the Shopify Admin schema. Shopify rejects a whole query when one
// field is unknown: Order.totalDutiesSet (Order has originalTotalDutiesSet and
// currentTotalDutiesSet) made the enrichment query fail for every order, and
// shipping, tax and duties were never stored. The field lists come from
// generated Admin schema types; see fixtures/shopifyAdminFields.json.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const known = require('./fixtures/shopifyAdminFields.json');
const { ORDER_FIELD_TIERS } = require('../orderMoney');

// The richest tier: every field any order query can select.
const FULL_SELECTION = ORDER_FIELD_TIERS[0].selection;

/** Minimal GraphQL selection parser: field tree with inline-fragment types. */
function parseSelection(text) {
  const tokens = text.match(/\.\.\.|[A-Za-z_][A-Za-z0-9_]*|[{}()]|"[^"]*"|\$[A-Za-z_][A-Za-z0-9_]*|[:!,[\]=]|-?\d+(?:\.\d+)?/g) || [];
  let i = 0;
  function block() {
    const fields = [];
    while (i < tokens.length && tokens[i] !== '}') {
      if (tokens[i] === '...') {
        i += 1;
        assert.equal(tokens[i], 'on', 'only inline fragments are supported');
        const type = tokens[i + 1];
        i += 2;
        assert.equal(tokens[i], '{');
        i += 1;
        fields.push({ fragment: type, children: block() });
        i += 1;
        continue;
      }
      const name = tokens[i];
      i += 1;
      if (tokens[i] === '(') {
        let depth = 0;
        do {
          if (tokens[i] === '(') depth += 1;
          if (tokens[i] === ')') depth -= 1;
          i += 1;
        } while (depth > 0);
      }
      let children = null;
      if (tokens[i] === '{') {
        i += 1;
        children = block();
        i += 1;
      }
      fields.push({ name, children });
    }
    return fields;
  }
  // Skip "query Name(...)" to the operation's selection set.
  while (tokens[i] !== '{') {
    if (tokens[i] === '(') {
      let depth = 0;
      do {
        if (tokens[i] === '(') depth += 1;
        if (tokens[i] === ')') depth -= 1;
        i += 1;
      } while (depth > 0);
    } else i += 1;
  }
  i += 1;
  return block();
}

const child = (fields, name) => fields.find((field) => field.name === name)?.children;
const fragment = (fields, type) => fields.find((field) => field.fragment === type)?.children;

/** Returns "Type.field" for every selected field the schema does not have. */
function unknownFields(type, fields) {
  const allowed = new Set(known[type]);
  const bad = [];
  for (const field of fields) {
    if (field.fragment) continue;
    if (!allowed.has(field.name)) bad.push(`${type}.${field.name}`);
    if (type === 'Order' && field.name === 'shippingLines' && field.children) {
      bad.push(...unknownFields('ShippingLine', child(field.children, 'nodes') || []));
    }
  }
  return bad;
}

// Read from source so the test needs no database client.
function templateLiteral(file, marker) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const at = source.indexOf(marker);
  assert.ok(at > 0, `${marker} not found in ${file}`);
  const start = source.lastIndexOf('`', at);
  const end = source.indexOf('`', at);
  return source.slice(start + 1, end).replace(/\$\{selection\}/g, FULL_SELECTION);
}

test('the parser and fixture catch the field that broke enrichment', () => {
  const broken = parseSelection('query { node(id: "x") { ... on Order { id totalDutiesSet { shopMoney { amount } } } } }');
  assert.deepEqual(unknownFields('Order', fragment(child(broken, 'node'), 'Order')), ['Order.totalDutiesSet']);
  const checkout = parseSelection('query { abandonedCheckouts(first: 1) { nodes { id totalDiscountsSet { shopMoney { amount } } } } }');
  assert.deepEqual(unknownFields('AbandonedCheckout', child(child(checkout, 'abandonedCheckouts'), 'nodes')), ['AbandonedCheckout.totalDiscountsSet']);
});

test('the order sync query selects only real Order fields', () => {
  const tree = parseSelection(templateLiteral('shopifySync.js', 'query Orders('));
  const nodes = child(child(tree, 'orders'), 'nodes');
  assert.ok(nodes.some((field) => field.name === 'shippingLines'), 'the sync selects shipping lines');
  assert.ok(nodes.some((field) => field.name === 'totalTaxSet'), 'the sync selects tax');
  assert.ok(nodes.some((field) => field.name === 'shippingAddress'), 'the full tier selects the ship-to country');
  assert.deepEqual(unknownFields('Order', nodes), []);
});

test('the order enrichment query selects only real Order fields', () => {
  const tree = parseSelection(templateLiteral('orderEnrichment.js', 'query RevlumaOrderOverview('));
  assert.deepEqual(unknownFields('Order', fragment(child(tree, 'node'), 'Order')), []);
});

test('the order money audit query selects only real Order fields', () => {
  const tree = parseSelection(templateLiteral('leakProgram/orderMoneyAudit.js', 'query RevlumaOrderMoneyAudit('));
  assert.deepEqual(unknownFields('Order', fragment(child(tree, 'nodes'), 'Order')), []);
});

test('the abandoned checkout sync query selects only real AbandonedCheckout fields', () => {
  const tree = parseSelection(templateLiteral('shopifySync.js', 'query AbandonedCheckouts('));
  assert.deepEqual(unknownFields('AbandonedCheckout', child(child(tree, 'abandonedCheckouts'), 'nodes')), []);
});

test('the checkout payload reads the discount field the query selects', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'shopifySync.js'), 'utf8');
  assert.match(source, /discount_amount: money\(checkout\.totalDiscountSet\)/);
  assert.doesNotMatch(source, /checkout\.totalDiscountsSet/);
});

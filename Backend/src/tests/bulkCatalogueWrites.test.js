'use strict';

// Catalogue and inventory synchronization write set-based statements (one
// round trip per table per page) instead of one upsert per row, so API
// requests no longer queue behind thousands of writes while a store syncs.
// These tests prove the set-based path persists exactly what the per-row path
// persisted, never interpolates values into SQL, and fails closed.

const test = require('node:test');
const assert = require('node:assert/strict');
const { attachBulkSql } = require('./helpers/bulkSqlFake');

const GRAPHQL_PATH = require.resolve('../services/shopifyGraphql');
const DB_PATH = require.resolve('../configs/database');
const STORE = { id: '11111111-1111-4111-8111-111111111111', shop_domain: 'bulk.myshopify.com', access_token: 'enc' };

function fresh(db, graphql) {
  require.cache[DB_PATH] = { id: DB_PATH, filename: DB_PATH, loaded: true, exports: { prisma: db } };
  require.cache[GRAPHQL_PATH] = { id: GRAPHQL_PATH, filename: GRAPHQL_PATH, loaded: true, exports: { shopifyGraphql: graphql } };
  for (const key of Object.keys(require.cache)) {
    if (/productSync|inventorySync|syncDomainState|bulkUpsert/.test(key)) delete require.cache[key];
  }
}

// ---------------------------------------------------------------- helper unit

test('bulkUpsert sends values only as one bound JSON parameter, chunked and de-duplicated', async () => {
  fresh({}, async () => ({}));
  const { bulkUpsert, VARIANT_SPEC } = require('../services/bulkUpsert');
  const calls = [];
  const db = { $executeRawUnsafe: async (sql, ...params) => { calls.push({ sql, params }); return 0; } };
  const hostile = "x'); DROP TABLE products; --";
  const rows = Array.from({ length: 5 }, (_, index) => ({
    store_id: STORE.id, product_external_id: 'p1', external_id: `v${index % 4}`, title: hostile,
    selected_options: [], synced_at: new Date('2026-12-04T08:00:00Z'), position: index, price: undefined,
  }));
  const sent = await bulkUpsert(db, VARIANT_SPEC, rows, { chunkSize: 2 });
  assert.equal(sent, 4, 'duplicate conflict keys collapse (last wins)');
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.ok(!call.sql.includes(hostile) && !call.sql.includes('DROP'), 'no value is interpolated into SQL');
    assert.match(call.sql, /jsonb_to_recordset\(\$1::jsonb\)/);
    assert.equal(call.params.length, 1);
  }
  const payload = calls.flatMap(call => JSON.parse(call.params[0]));
  const v0 = payload.find(row => row.external_id === 'v0');
  assert.equal(v0.position, 4, 'the last duplicate wins');
  assert.equal(v0.title, hostile);
  assert.equal(v0.price, null, 'undefined is sent as NULL');
  assert.equal(v0.synced_at, '2026-12-04T08:00:00.000Z');
  assert.deepEqual(Object.keys(v0), VARIANT_SPEC.columns.map(column => column.name));
});

test('bulkUpsert rejects specs outside the identifier/type grammar and writes nothing for no rows', async () => {
  fresh({}, async () => ({}));
  const { bulkUpsert, buildSql, PRODUCT_SPEC } = require('../services/bulkUpsert');
  const calls = [];
  const db = { $executeRawUnsafe: async () => { calls.push(1); } };
  assert.equal(await bulkUpsert(db, PRODUCT_SPEC, []), 0);
  assert.equal(calls.length, 0);
  assert.throws(() => buildSql({ ...PRODUCT_SPEC, table: 'products; drop' }), /invalid table/);
  assert.throws(() => buildSql({ ...PRODUCT_SPEC, columns: [...PRODUCT_SPEC.columns, { name: 'x', type: 'text); --' }] }), /invalid type/);
  assert.throws(() => buildSql({ ...PRODUCT_SPEC, conflict: ['nope'] }), /conflict/);
  assert.throws(() => buildSql({ ...PRODUCT_SPEC, update: ['nope'] }), /not listed/);
  assert.match(buildSql(PRODUCT_SPEC), /created_at = COALESCE\(EXCLUDED\.created_at, products\.created_at\)/);
});

// ------------------------------------------------------------- product sync

function catalogueDb() {
  const state = { products: [], variants: [] };
  const upsertInto = (key) => async ({ where, create, update }) => {
    const id = where.store_id_external_id.external_id;
    const existing = state[key].find(row => row.store_id === where.store_id_external_id.store_id && row.external_id === id);
    if (existing) Object.assign(existing, update);
    else state[key].push({ ...create });
  };
  const db = {
    state,
    products: { upsert: upsertInto('products') },
    product_variants: {
      upsert: upsertInto('variants'),
      deleteMany: async ({ where }) => {
        const before = state.variants.length;
        const products = where.product_external_id?.in || [where.product_external_id];
        const keep = where.external_id.notIn;
        state.variants = state.variants.filter(row => row.store_id !== where.store_id
          || !products.includes(row.product_external_id) || keep.includes(row.external_id));
        return { count: before - state.variants.length };
      },
    },
  };
  return db;
}

function product(id, variants, extra = {}) {
  return {
    id: `gid://shopify/Product/${id}`, title: `Product ${id}`, handle: `product-${id}`, description: 'd',
    productType: 'Widget', vendor: 'V', status: 'ACTIVE', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    tags: ['t'], options: [{ name: 'Size', position: 1, values: ['S'] }],
    priceRangeV2: { minVariantPrice: { amount: '10.00', currencyCode: 'EUR' } },
    compareAtPriceRange: { maxVariantCompareAtPrice: null },
    variants: { nodes: variants.map((variant, index) => ({
      id: `gid://shopify/ProductVariant/${variant}`, title: `V${variant}`, sku: `SKU-${variant}`, barcode: null, position: index + 1,
      price: '10.00', compareAtPrice: null, availableForSale: true, selectedOptions: [{ name: 'Size', value: 'S' }],
      inventoryItem: { id: `gid://shopify/InventoryItem/${variant}`, tracked: true, requiresShipping: true, measurement: { weight: { value: 0.5, unit: 'KILOGRAMS' } } },
    })), pageInfo: { hasNextPage: false, endCursor: null } },
    ...extra,
  };
}

function pagedGraphql(pages) {
  return async (_store, query, variables) => {
    if (!query.includes('RevlumaProducts')) throw new Error('unexpected query');
    const cursor = Object.values(variables || {}).find(value => typeof value === 'string' && /^c\d+$/.test(value));
    const index = cursor ? Number(cursor.slice(1)) : 0;
    const next = index + 1 < pages.length ? `c${index + 1}` : null;
    return { products: { nodes: pages[index], pageInfo: { hasNextPage: Boolean(next), endCursor: next } } };
  };
}

const normalize = rows => rows.map(row => {
  const out = { ...row };
  delete out.synced_at; // stamped at mapping time on both paths
  for (const key of Object.keys(out)) {
    if (out[key] instanceof Date) out[key] = out[key].toISOString();
    if (typeof out[key] === 'number' && ['weight'].includes(key)) out[key] = String(out[key]);
  }
  return out;
}).sort((a, b) => a.external_id.localeCompare(b.external_id));

test('the set-based product path persists exactly what the per-row path persists, in 3 statements per page', async () => {
  const pages = [[product('1', ['11', '12']), product('2', ['21'])], [product('3', ['31', '32', '33'])]];

  const perRow = catalogueDb();
  fresh(perRow, pagedGraphql(pages));
  const legacyCount = await require('../services/productSync').syncProducts(STORE);

  const bulk = catalogueDb();
  const statements = attachBulkSql(bulk);
  let deletes = 0;
  const originalDelete = bulk.product_variants.deleteMany;
  bulk.product_variants.deleteMany = async (args) => { deletes += 1; return originalDelete(args); };
  fresh(bulk, pagedGraphql(pages));
  const bulkCount = await require('../services/productSync').syncProducts(STORE);

  assert.equal(bulkCount, legacyCount);
  assert.equal(bulk.state.products.length, 3);
  assert.equal(bulk.state.variants.length, 6);
  assert.deepEqual(normalize(bulk.state.products), normalize(perRow.state.products));
  assert.deepEqual(normalize(bulk.state.variants), normalize(perRow.state.variants));
  assert.equal(statements.length, 4, 'one products and one variants statement per page');
  assert.equal(deletes, 2, 'one reconciliation per page');
});

test('a re-sync updates in place, drops variants Shopify no longer returns, and keeps a recorded created_at', async () => {
  const db = catalogueDb();
  attachBulkSql(db);
  fresh(db, pagedGraphql([[product('1', ['11', '12'])]]));
  await require('../services/productSync').syncProducts(STORE);
  const createdAt = db.state.products[0].created_at.toISOString();

  fresh(db, pagedGraphql([[product('1', ['12'], { title: 'Renamed', createdAt: null })]]));
  await require('../services/productSync').syncProducts(STORE);
  assert.equal(db.state.products.length, 1);
  assert.equal(db.state.products[0].name, 'Renamed');
  assert.equal(db.state.products[0].created_at.toISOString(), createdAt, 'NULL never overwrites a recorded created_at');
  assert.deepEqual(db.state.variants.map(row => row.external_id), ['12']);
});

test('a malformed product fails the page before anything is written', async () => {
  const db = catalogueDb();
  const statements = attachBulkSql(db);
  const broken = product('1', ['11']);
  broken.id = null;
  fresh(db, pagedGraphql([[product('2', ['21']), broken]]));
  await assert.rejects(require('../services/productSync').syncProducts(STORE), (error) => error.code === 'SHOPIFY_PRODUCT_MALFORMED');
  assert.equal(statements.length, 0);
  assert.equal(db.state.products.length, 0);
});

test('a database failure during a set-based write fails the sync loudly with progress context', async () => {
  const db = catalogueDb();
  attachBulkSql(db, { onStatement: async (sql) => {
    if (sql.startsWith('INSERT INTO product_variants')) throw Object.assign(new Error('connection reset'), { code: 'P1017' });
  } });
  fresh(db, pagedGraphql([[product('1', ['11'])]]));
  await assert.rejects(require('../services/productSync').syncProducts(STORE), (error) => error.code === 'P1017' && error.sync_stage === 'product_sync');
});

// ----------------------------------------------------------- inventory sync

function inventoryDb() {
  const state = { items: [], levels: [], ledger: [] };
  const keyed = (table, keyFor) => ({
    upsert: async ({ create, update }) => {
      const found = state[table].find(row => keyFor(row) === keyFor(create));
      if (found) Object.assign(found, update);
      else state[table].push({ ...create, id: `${table}-${state[table].length + 1}` });
    },
  });
  const itemKey = row => `${row.store_id}|${row.external_id}`;
  const levelKey = row => `${row.store_id}|${row.inventory_item_external_id}|${row.location_external_id}`;
  return {
    state,
    inventory_items: {
      ...keyed('items', itemKey),
      findMany: async ({ where }) => state.items.filter(row => row.store_id === where.store_id && (!where.external_id?.in || where.external_id.in.includes(row.external_id))),
      deleteMany: async ({ where }) => {
        const before = state.items.length;
        state.items = state.items.filter(row => row.store_id !== where.store_id || where.external_id.notIn.includes(row.external_id));
        return { count: before - state.items.length };
      },
    },
    inventory_levels: {
      ...keyed('levels', levelKey),
      findMany: async ({ where }) => state.levels.filter(row => row.store_id === where.store_id),
      deleteMany: async ({ where }) => {
        const before = state.levels.length;
        state.levels = state.levels.filter(row => row.store_id !== where.store_id || !where.id.in.includes(row.id));
        return { count: before - state.levels.length };
      },
    },
    store_sync_domain_states: {
      upsert: async (args) => { state.ledger.push(args); return {}; },
      findUnique: async () => null,
      findFirst: async () => null,
      updateMany: async () => ({ count: 1 }),
    },
  };
}

function inventoryGraphql(items) {
  return async (_store, query) => {
    if (/inventoryItems/.test(query)) return { inventoryItems: { nodes: items, pageInfo: { hasNextPage: false, endCursor: null } } };
    throw new Error('unexpected query');
  };
}

const invItem = (id, quantities) => ({
  id: `gid://shopify/InventoryItem/${id}`, sku: `SKU-${id}`, tracked: true, requiresShipping: true,
  measurement: { weight: { value: 1.25, unit: 'KILOGRAMS' } }, createdAt: '2026-11-01T12:00:00Z', updatedAt: '2026-11-06T12:00:00Z',
  inventoryLevels: { nodes: quantities.map((available, index) => ({
    location: { id: `gid://shopify/Location/${index + 1}` },
    quantities: [{ name: 'available', quantity: available }, { name: 'on_hand', quantity: available }],
  })), pageInfo: { hasNextPage: false, endCursor: null } },
});

test('inventory writes every item and level in two set-based statements and reconciles as before', async () => {
  const db = inventoryDb();
  const statements = attachBulkSql(db);
  fresh(db, inventoryGraphql([invItem('1', [3, 4]), invItem('2', [0])]));
  const first = await require('../services/inventorySync').syncInventory(STORE, db);
  assert.equal(first.items, 2);
  assert.equal(first.levels, 3);
  assert.equal(statements.length, 2);
  assert.deepEqual(statements.map(entry => /^INSERT INTO ([a-z_]+)/.exec(entry.sql)[1]), ['inventory_items', 'inventory_levels']);
  assert.equal(db.state.levels.find(row => row.inventory_item_external_id === '1' && /(^|\/)2$/.test(row.location_external_id)).quantities.available, 4);

  fresh(db, inventoryGraphql([invItem('1', [9])]));
  const second = await require('../services/inventorySync').syncInventory(STORE, db);
  assert.equal(second.deletedItems, 1);
  assert.equal(second.deletedLevels, 2);
  assert.deepEqual(db.state.items.map(row => row.external_id), ['1']);
  assert.equal(db.state.levels.length, 1);
  assert.equal(db.state.levels[0].quantities.available, 9, 'an existing item/location row is updated in place');
});

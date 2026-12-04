'use strict';

/**
 * Set-based upserts for catalogue synchronization.
 *
 * The database is a network round trip away from the API (Render -> Supabase
 * eu-west-1). Server-side, a variant upsert executes in ~0.35 ms, but one round
 * trip per row turned a 1,121-product / 3,371-variant catalogue into ~5,600
 * sequential queries (10+ minutes), and API requests queued behind them in
 * the shared connection pool: the Integrations page timed out while products
 * were syncing. One `INSERT ... SELECT FROM jsonb_to_recordset(...) ON CONFLICT
 * DO UPDATE` per chunk writes hundreds of rows in a single round trip.
 *
 * Safety:
 *  - Row values travel in ONE bound parameter (a JSON document); they are never
 *    interpolated into SQL text.
 *  - Table, column, type and conflict names come from static specs in this
 *    repository and are validated against a strict identifier/type grammar.
 *  - Rows are de-duplicated by the conflict key (last wins) so Postgres never
 *    sees the same key twice in one statement ("cannot affect row a second
 *    time").
 *  - Columns absent from a row are sent as NULL, so specs list exactly the
 *    columns the mapper always produces.
 */

const IDENT = /^[a-z_][a-z0-9_]*$/;
const TYPE = /^(uuid|text|varchar|boolean|integer|bigint|numeric|jsonb|timestamptz|timestamp)$/;
const DEFAULT_CHUNK = 500;

function assertSpec({ table, columns, conflict, update }) {
  if (!IDENT.test(table)) throw new TypeError(`bulkUpsert: invalid table ${table}`);
  if (!Array.isArray(columns) || !columns.length) throw new TypeError('bulkUpsert: columns are required');
  const names = new Set();
  for (const column of columns) {
    if (!IDENT.test(column.name)) throw new TypeError(`bulkUpsert: invalid column ${column.name}`);
    if (!TYPE.test(column.type)) throw new TypeError(`bulkUpsert: invalid type ${column.type}`);
    names.add(column.name);
  }
  if (!Array.isArray(conflict) || !conflict.length || conflict.some(name => !names.has(name))) {
    throw new TypeError('bulkUpsert: conflict columns must be listed columns');
  }
  for (const entry of update) {
    const name = typeof entry === 'string' ? entry : entry.name;
    if (!names.has(name)) throw new TypeError(`bulkUpsert: update column ${name} is not listed`);
    if (typeof entry !== 'string' && !['coalesce_existing'].includes(entry.mode)) {
      throw new TypeError(`bulkUpsert: unsupported update mode ${entry.mode}`);
    }
  }
}

function buildSql(spec) {
  assertSpec(spec);
  const { table, columns, conflict, update } = spec;
  const names = columns.map(column => column.name);
  const recordType = columns.map(column => `${column.name} ${column.type}`).join(', ');
  const assignments = update.map((entry) => {
    if (typeof entry === 'string') return `${entry} = EXCLUDED.${entry}`;
    // coalesce_existing: never overwrite a recorded value with NULL.
    return `${entry.name} = COALESCE(EXCLUDED.${entry.name}, ${table}.${entry.name})`;
  });
  const action = assignments.length ? `DO UPDATE SET ${assignments.join(', ')}` : 'DO NOTHING';
  return `INSERT INTO ${table} (${names.join(', ')}) `
    + `SELECT ${names.join(', ')} FROM jsonb_to_recordset($1::jsonb) AS r(${recordType}) `
    + `ON CONFLICT (${conflict.join(', ')}) ${action}`;
}

function serializeValue(value) {
  if (value === undefined) return null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  if (value !== null && typeof value === 'object' && typeof value.toFixed === 'function' && typeof value.toJSON === 'function') {
    return value.toString(); // Prisma.Decimal
  }
  return value;
}

function dedupe(rows, conflict) {
  const byKey = new Map();
  for (const row of rows) byKey.set(conflict.map(name => String(row[name])).join('\u0000'), row);
  return [...byKey.values()];
}

/**
 * Upsert `rows` into `spec.table` in chunks. Returns the number of rows sent.
 * Requires a Prisma client (or transaction client) exposing $executeRawUnsafe.
 */
async function bulkUpsert(db, spec, rows, { chunkSize = DEFAULT_CHUNK } = {}) {
  const sql = buildSql(spec);
  if (!rows.length) return 0;
  const unique = dedupe(rows, spec.conflict);
  for (let start = 0; start < unique.length; start += chunkSize) {
    const chunk = unique.slice(start, start + chunkSize).map((row) => {
      const out = {};
      for (const column of spec.columns) out[column.name] = serializeValue(row[column.name]);
      return out;
    });
    await db.$executeRawUnsafe(sql, JSON.stringify(chunk));
  }
  return unique.length;
}

function supportsBulk(db) {
  return Boolean(db) && typeof db.$executeRawUnsafe === 'function';
}

// Static specs: every column the corresponding mapper always produces.
const PRODUCT_SPEC = {
  table: 'products',
  conflict: ['store_id', 'external_id'],
  columns: [
    { name: 'store_id', type: 'uuid' }, { name: 'external_id', type: 'varchar' },
    { name: 'parent_external_id', type: 'varchar' }, { name: 'name', type: 'varchar' },
    { name: 'slug', type: 'varchar' }, { name: 'type', type: 'varchar' }, { name: 'status', type: 'varchar' },
    { name: 'description', type: 'text' }, { name: 'sku', type: 'varchar' },
    { name: 'price', type: 'numeric' }, { name: 'regular_price', type: 'numeric' }, { name: 'sale_price', type: 'numeric' },
    { name: 'on_sale', type: 'boolean' }, { name: 'purchasable', type: 'boolean' },
    { name: 'weight', type: 'numeric' }, { name: 'dimensions', type: 'jsonb' },
    { name: 'created_at', type: 'timestamp' }, { name: 'updated_at', type: 'timestamp' },
  ],
  update: [
    'parent_external_id', 'name', 'slug', 'type', 'status', 'description', 'sku', 'price', 'regular_price',
    'sale_price', 'on_sale', 'purchasable', 'weight', 'dimensions',
    { name: 'created_at', mode: 'coalesce_existing' }, 'updated_at',
  ],
};

const VARIANT_SPEC = {
  table: 'product_variants',
  conflict: ['store_id', 'external_id'],
  columns: [
    { name: 'store_id', type: 'uuid' }, { name: 'product_external_id', type: 'varchar' },
    { name: 'external_id', type: 'varchar' }, { name: 'title', type: 'varchar' },
    { name: 'sku', type: 'varchar' }, { name: 'barcode', type: 'varchar' },
    { name: 'price', type: 'numeric' }, { name: 'compare_at_price', type: 'numeric' },
    { name: 'inventory_item_external_id', type: 'varchar' }, { name: 'weight', type: 'numeric' },
    { name: 'weight_unit', type: 'varchar' }, { name: 'requires_shipping', type: 'boolean' },
    { name: 'tracked', type: 'boolean' }, { name: 'available_for_sale', type: 'boolean' },
    { name: 'selected_options', type: 'jsonb' }, { name: 'position', type: 'integer' },
    { name: 'updated_at', type: 'timestamptz' }, { name: 'synced_at', type: 'timestamptz' },
  ],
  update: [
    'product_external_id', 'title', 'sku', 'barcode', 'price', 'compare_at_price', 'inventory_item_external_id',
    'weight', 'weight_unit', 'requires_shipping', 'tracked', 'available_for_sale', 'selected_options', 'position',
    'updated_at', 'synced_at',
  ],
};

const INVENTORY_ITEM_SPEC = {
  table: 'inventory_items',
  conflict: ['store_id', 'external_id'],
  columns: [
    { name: 'store_id', type: 'uuid' }, { name: 'external_id', type: 'varchar' }, { name: 'sku', type: 'varchar' },
    { name: 'tracked', type: 'boolean' }, { name: 'requires_shipping', type: 'boolean' },
    { name: 'weight', type: 'numeric' }, { name: 'weight_unit', type: 'varchar' },
    { name: 'created_at', type: 'timestamptz' }, { name: 'updated_at', type: 'timestamptz' },
    { name: 'synced_at', type: 'timestamptz' },
  ],
  update: ['sku', 'tracked', 'requires_shipping', 'weight', 'weight_unit', 'created_at', 'updated_at', 'synced_at'],
};

const INVENTORY_LEVEL_SPEC = {
  table: 'inventory_levels',
  conflict: ['store_id', 'inventory_item_external_id', 'location_external_id'],
  columns: [
    { name: 'store_id', type: 'uuid' }, { name: 'inventory_item_external_id', type: 'varchar' },
    { name: 'location_external_id', type: 'varchar' }, { name: 'quantities', type: 'jsonb' },
    { name: 'synced_at', type: 'timestamptz' },
  ],
  update: ['quantities', 'synced_at'],
};

module.exports = {
  bulkUpsert,
  buildSql,
  supportsBulk,
  serializeValue,
  PRODUCT_SPEC,
  VARIANT_SPEC,
  INVENTORY_ITEM_SPEC,
  INVENTORY_LEVEL_SPEC,
  DEFAULT_CHUNK,
};

'use strict';

/**
 * Test double for services/bulkUpsert: interprets the generated
 * `INSERT ... SELECT FROM jsonb_to_recordset($1) ... ON CONFLICT ... DO UPDATE`
 * statement and applies it row by row through a fake's Prisma-style `upsert`,
 * with the same semantics Postgres applies (EXCLUDED values, COALESCE for
 * coalesce_existing columns, typed timestamps). Every statement is recorded.
 */
function attachBulkSql(db, { onStatement } = {}) {
  const statements = [];
  db.$executeRawUnsafe = async (sql, ...params) => {
    statements.push({ sql, params });
    if (onStatement) await onStatement(sql, params);
    const table = /^INSERT INTO ([a-z_]+) \(/.exec(sql)?.[1];
    const conflict = /ON CONFLICT \(([^)]+)\)/.exec(sql)?.[1].split(', ');
    const recordType = /AS r\(([^)]+)\)/.exec(sql)?.[1].split(', ').map(part => part.split(' '));
    const setClause = /DO UPDATE SET (.+)$/.exec(sql)?.[1] || '';
    if (!table || !conflict || !recordType || params.length !== 1 || typeof params[0] !== 'string') {
      throw new Error(`bulkSqlFake: unexpected statement ${sql}`);
    }
    const types = Object.fromEntries(recordType);
    const assignments = setClause ? setClause.split(/, (?=[a-z_]+ = )/).map((part) => {
      const [name, expression] = part.split(' = ');
      return { name, coalesce: expression.startsWith('COALESCE(') };
    }) : [];
    const rows = JSON.parse(params[0]);
    const delegate = db[table];
    for (const raw of rows) {
      const row = {};
      for (const [name, value] of Object.entries(raw)) {
        row[name] = value !== null && /^timestamp/.test(types[name]) ? new Date(value) : value;
      }
      const where = { [conflict.join('_')]: Object.fromEntries(conflict.map(name => [name, row[name]])) };
      const update = {};
      for (const { name, coalesce } of assignments) {
        if (coalesce && row[name] === null) continue; // keep the recorded value
        update[name] = row[name];
      }
      await delegate.upsert({ where, create: row, update });
    }
    return rows.length;
  };
  return statements;
}

module.exports = { attachBulkSql };

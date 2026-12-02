'use strict';
/**
 * A small in-memory stand-in for the Prisma client, covering the query shapes
 * used by services/sessionSecurity and the auth/session controllers:
 * equality, null, { in, not, gt, gte, lt, lte, equals }, compound unique keys
 * (user_id_device_hash), select, orderBy, take, interactive and array
 * transactions. Not a general Prisma emulator.
 */
const crypto = require('crypto');

const COMPOUND_KEYS = { user_id_device_hash: ['user_id', 'device_hash'] };

function comparable(value) {
  return value instanceof Date ? value.getTime() : value;
}

function matchesValue(actual, condition) {
  if (condition === null) return actual === null || actual === undefined;
  if (condition instanceof Date) return comparable(actual) === condition.getTime();
  if (typeof condition !== 'object') return actual === condition;
  return Object.entries(condition).every(([op, expected]) => {
    const a = comparable(actual);
    const e = comparable(expected);
    switch (op) {
      case 'equals': return a === e;
      case 'in': return expected.map(comparable).includes(a);
      case 'notIn': return !expected.map(comparable).includes(a);
      case 'not': return expected === null ? actual !== null && actual !== undefined : !matchesValue(actual, expected);
      case 'gt': return a !== null && a !== undefined && a > e;
      case 'gte': return a !== null && a !== undefined && a >= e;
      case 'lt': return a !== null && a !== undefined && a < e;
      case 'lte': return a !== null && a !== undefined && a <= e;
      case 'mode': return true;
      default: throw new Error(`memoryPrisma: unsupported operator ${op}`);
    }
  });
}

function matches(row, where = {}) {
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'AND') return condition.every((part) => matches(row, part));
    if (key === 'OR') return condition.some((part) => matches(row, part));
    if (key === 'NOT') return !matches(row, condition);
    if (COMPOUND_KEYS[key]) return COMPOUND_KEYS[key].every((field) => row[field] === condition[field]);
    return matchesValue(row[key], condition);
  });
}

function pick(row, select) {
  if (!row || !select) return row ? { ...row } : row;
  return Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]]));
}

function sortRows(rows, orderBy) {
  if (!orderBy) return rows;
  const orders = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((left, right) => {
    for (const order of orders) {
      const [field, direction] = Object.entries(order)[0];
      const a = comparable(left[field]);
      const b = comparable(right[field]);
      if (a === b) continue;
      const result = a > b ? 1 : -1;
      return direction === 'desc' ? -result : result;
    }
    return 0;
  });
}

const DEFAULTS = {
  user_sessions: () => ({ revoked_at: null, revoked_reason: null, revoked_by: null, device_id: null, auth_method: 'password', mfa_verified: false, city: null, region: null, country: null, country_code: null, created_at: new Date(), last_seen_at: new Date() }),
  user_devices: () => ({ mfa_trusted_until: null, city: null, country: null, first_seen_at: new Date(), last_seen_at: new Date() }),
  security_events: () => ({ session_id: null, metadata: null, created_at: new Date() }),
  security_action_tokens: () => ({ used_at: null, session_id: null, created_at: new Date() }),
  refresh_tokens: () => ({ is_revoked: false, created_at: new Date(), last_used_at: null }),
  login_attempts: () => ({ ip_address: null, attempted_at: new Date() }),
};

// Prisma atomic number operations ({ increment: 1 }) on update data.
function applyData(row, data) {
  for (const [key, value] of Object.entries(data || {})) {
    if (value && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value) && 'increment' in value) {
      row[key] = (Number(row[key]) || 0) + value.increment;
    } else {
      row[key] = value;
    }
  }
  return row;
}

function createMemoryPrisma(seed = {}, { now = () => Date.now() } = {}) {
  const tables = {};
  const calls = [];

  function table(name) {
    if (!tables[name]) tables[name] = [];
    return tables[name];
  }

  function model(name) {
    const rows = () => table(name);
    const uniqueConflict = (data) => {
      const uniques = { user_devices: [['user_id', 'device_hash']], refresh_tokens: [['token_hash']], security_action_tokens: [['token_hash']], user_sessions: [['id']] }[name] || [['id']];
      return uniques.some((fields) => rows().some((row) => fields.every((field) => row[field] === data[field])));
    };
    const api = {
      async findUnique({ where, select } = {}) {
        calls.push([name, 'findUnique', where]);
        return pick(rows().find((row) => matches(row, where)) || null, select);
      },
      async findFirst({ where, select, orderBy } = {}) {
        calls.push([name, 'findFirst', where]);
        return pick(sortRows(rows().filter((row) => matches(row, where)), orderBy)[0] || null, select);
      },
      async findMany({ where, select, orderBy, take } = {}) {
        calls.push([name, 'findMany', where]);
        const found = sortRows(rows().filter((row) => matches(row, where)), orderBy);
        return found.slice(0, take ?? found.length).map((row) => pick(row, select));
      },
      async count({ where } = {}) {
        return rows().filter((row) => matches(row, where)).length;
      },
      async create({ data, select } = {}) {
        calls.push([name, 'create', data]);
        const row = { id: crypto.randomUUID(), ...(DEFAULTS[name]?.() || {}), ...data };
        if (uniqueConflict(row)) {
          const error = new Error(`Unique constraint failed on ${name}`);
          error.code = 'P2002';
          throw error;
        }
        rows().push(row);
        return pick(row, select);
      },
      async update({ where, data, select } = {}) {
        calls.push([name, 'update', where, data]);
        const row = rows().find((candidate) => matches(candidate, where));
        if (!row) {
          const error = new Error(`Record to update not found in ${name}`);
          error.code = 'P2025';
          throw error;
        }
        applyData(row, data);
        return pick(row, select);
      },
      async updateMany({ where, data } = {}) {
        calls.push([name, 'updateMany', where, data]);
        const found = rows().filter((row) => matches(row, where));
        found.forEach((row) => applyData(row, data));
        return { count: found.length };
      },
      async upsert({ where, create, update } = {}) {
        calls.push([name, 'upsert', where]);
        const row = rows().find((candidate) => matches(candidate, where));
        if (row) return applyData(row, update);
        return api.create({ data: create });
      },
      async deleteMany({ where } = {}) {
        calls.push([name, 'deleteMany', where]);
        const keep = rows().filter((row) => !matches(row, where));
        const count = rows().length - keep.length;
        tables[name] = keep;
        return { count };
      },
      async delete({ where } = {}) {
        const row = rows().find((candidate) => matches(candidate, where));
        tables[name] = rows().filter((candidate) => candidate !== row);
        return row;
      },
    };
    return api;
  }

  for (const [name, rows] of Object.entries(seed)) tables[name] = rows.map((row) => ({ ...(DEFAULTS[name]?.() || {}), ...row }));

  const client = new Proxy({}, {
    get(target, prop) {
      if (prop === '$transaction') {
        return async (work) => {
          if (Array.isArray(work)) return Promise.all(work);
          // Shallow row copies, so a thrown error rolls the transaction back.
          const snapshot = Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]));
          try {
            return await work(client);
          } catch (error) {
            for (const name of Object.keys(tables)) delete tables[name];
            Object.assign(tables, snapshot);
            throw error;
          }
        };
      }
      if (prop === '$executeRaw') {
        // Only the housekeeping idle-session sweep uses raw SQL.
        return async () => {
          const at = now();
          let count = 0;
          for (const session of table('user_sessions')) {
            if (session.revoked_at) continue;
            const live = table('refresh_tokens').some((token) => token.family_id === session.id && !token.is_revoked && new Date(token.expires_at).getTime() > at);
            const expired = new Date(session.expires_at).getTime() <= at;
            if ((expired || !live) && new Date(session.last_seen_at).getTime() < at - 60 * 60 * 1000) {
              session.revoked_at = new Date(at);
              session.revoked_reason = 'expired';
              count++;
            }
          }
          return count;
        };
      }
      if (prop === '_tables') return tables;
      if (prop === '_calls') return calls;
      if (prop === 'then') return undefined;
      return model(prop);
    },
  });
  return client;
}

module.exports = { createMemoryPrisma, matches };

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const demand = require('../services/businessStateDemand');
const { selectBusinessStateOrganization, CONNECTED_STORE_STATUSES } = require('../services/businessStateSelection');

const ORG_PILOT = 'dd4dcd97-d08c-4bee-8a06-71f3688c90d5';
const ORG_EMPTY = 'fe62c83d-f024-4ca7-87b9-9d38e76229e3';
const ORG_DUE_A = '1dc6aa19-9737-4770-a340-ff812a8b139a';
const ORG_DUE_B = '91d88743-c1f0-4260-a276-af3b4d19b1cc';
const NOW = new Date('2026-12-04T10:40:00Z');

/**
 * Minimal in-memory Prisma covering the three queries the selector makes.
 * orgs: [{ id, created_at, stores: [{ status }], current: { valid_until } | null }]
 */
function fakePrisma(orgs) {
  const calls = [];
  return {
    calls,
    stores: {
      async findMany({ where }) {
        calls.push('stores');
        const ids = new Set(where.organization_id.in);
        return orgs
          .filter((org) => ids.has(org.id))
          .flatMap((org) => org.stores.filter((s) => where.status.in.includes(s.status)).map(() => ({ organization_id: org.id })));
      },
    },
    organizations: {
      async findMany({ where, take }) {
        calls.push('organizations');
        assert.deepEqual(where.business_states, { none: { is_current: true } });
        assert.deepEqual(where.stores, { some: { status: { in: CONNECTED_STORE_STATUSES } } });
        return orgs
          .filter((org) => !org.current && org.stores.some((s) => CONNECTED_STORE_STATUSES.includes(s.status)))
          .sort((a, b) => a.created_at - b.created_at)
          .slice(0, take)
          .map((org) => ({ id: org.id }));
      },
    },
    business_states: {
      async findMany({ where, take }) {
        calls.push('business_states');
        const limit = where.OR[0].valid_until.lte;
        return orgs
          .filter((org) => org.current && (org.current.valid_until === null || org.current.valid_until <= limit))
          .sort((a, b) => (a.current.valid_until ?? 0) - (b.current.valid_until ?? 0))
          .slice(0, take)
          .map((org) => ({ organization_id: org.id }));
      },
    },
  };
}

const production = () => [
  // Store-less organization created first: used to be picked forever.
  { id: ORG_EMPTY, created_at: new Date('2026-07-10T00:20:00Z'), stores: [], current: null },
  { id: ORG_DUE_A, created_at: new Date('2026-08-01T00:00:00Z'), stores: [{ status: 'active' }], current: { valid_until: new Date('2026-12-04T08:24:00Z') } },
  { id: ORG_DUE_B, created_at: new Date('2026-08-02T00:00:00Z'), stores: [{ status: 'active' }], current: { valid_until: new Date('2026-12-04T08:25:00Z') } },
  // The pilot: connected yesterday, never had a snapshot, and - as in
  // production at 11:06 on 4 Dec - in the middle of a routine sync.
  { id: ORG_PILOT, created_at: new Date('2026-12-03T19:28:00Z'), stores: [{ status: 'syncing' }], current: null },
];

test.beforeEach(() => demand._reset());

test('a newly connected store gets its first snapshot before expired refreshes', async () => {
  const picked = await selectBusinessStateOrganization({ prisma: fakePrisma(production()), now: NOW });
  assert.deepEqual(picked, { id: ORG_PILOT, reason: 'first_snapshot' });
});

test('an organization with no store is never selected', async () => {
  const orgs = production().filter((org) => org.id === ORG_EMPTY);
  const picked = await selectBusinessStateOrganization({ prisma: fakePrisma(orgs), now: NOW });
  assert.equal(picked, null);
});

test('a merchant request jumps the queue', async () => {
  demand.request(ORG_DUE_B, NOW.getTime());
  const picked = await selectBusinessStateOrganization({ prisma: fakePrisma(production()), now: NOW });
  assert.deepEqual(picked, { id: ORG_DUE_B, reason: 'requested' });
});

test('a request for an organization without a connected store is ignored', async () => {
  demand.request(ORG_EMPTY, NOW.getTime());
  const picked = await selectBusinessStateOrganization({ prisma: fakePrisma(production()), now: NOW });
  assert.deepEqual(picked, { id: ORG_PILOT, reason: 'first_snapshot' });
});

test('expired snapshots refresh oldest first once first snapshots are served', async () => {
  const orgs = production().filter((org) => org.id !== ORG_PILOT);
  const picked = await selectBusinessStateOrganization({ prisma: fakePrisma(orgs), now: NOW });
  assert.deepEqual(picked, { id: ORG_DUE_A, reason: 'due' });
});

test('an attempted organization cools down so the next one gets the slot', async () => {
  const prisma = fakePrisma(production());
  demand.noteAttempt(ORG_PILOT, NOW.getTime());
  assert.deepEqual(await selectBusinessStateOrganization({ prisma, now: NOW }), { id: ORG_DUE_A, reason: 'due' });
  demand.noteAttempt(ORG_DUE_A, NOW.getTime());
  assert.deepEqual(await selectBusinessStateOrganization({ prisma, now: NOW }), { id: ORG_DUE_B, reason: 'due' });
  demand.noteAttempt(ORG_DUE_B, NOW.getTime());
  assert.equal(await selectBusinessStateOrganization({ prisma, now: NOW }), null);
});

test('the cooldown expires and the organization is retried', async () => {
  const prisma = fakePrisma(production());
  demand.noteAttempt(ORG_PILOT, NOW.getTime() - demand.cooldownMs() - 1);
  assert.deepEqual(await selectBusinessStateOrganization({ prisma, now: NOW }), { id: ORG_PILOT, reason: 'first_snapshot' });
});

test('an attempt clears the pending request', () => {
  demand.request(ORG_PILOT);
  assert.deepEqual(demand.pendingRequests(), [ORG_PILOT]);
  demand.noteAttempt(ORG_PILOT);
  assert.deepEqual(demand.pendingRequests(), []);
});

test('requests are validated, deduplicated and bounded', () => {
  assert.equal(demand.request('not-a-uuid'), false);
  assert.equal(demand.request(null), false);
  assert.equal(demand.request(ORG_PILOT, 1), true);
  assert.equal(demand.request(ORG_PILOT, 2), true);
  assert.deepEqual(demand.pendingRequests(), [ORG_PILOT]);
  for (let i = 0; i < 250; i += 1) {
    demand.request(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, 10 + i);
  }
  assert.equal(demand.pendingRequests().length, 200);
});

test('stores that are syncing or in error still count; disconnected or pending do not', async () => {
  for (const status of ['active', 'connected', 'syncing', 'error']) {
    demand._reset();
    const orgs = [{ id: ORG_PILOT, created_at: new Date(), stores: [{ status }], current: null }];
    assert.deepEqual(await selectBusinessStateOrganization({ prisma: fakePrisma(orgs), now: NOW }), { id: ORG_PILOT, reason: 'first_snapshot' }, status);
  }
  for (const status of ['inactive', 'deleted', 'redacted', 'disconnected', 'pending', 'not_connected']) {
    demand._reset();
    const orgs = [{ id: ORG_PILOT, created_at: new Date(), stores: [{ status }], current: null }];
    assert.equal(await selectBusinessStateOrganization({ prisma: fakePrisma(orgs), now: NOW }), null, status);
  }
});

test('a requested organization whose store is mid-sync is served', async () => {
  demand.request(ORG_PILOT, NOW.getTime());
  const orgs = production().filter((org) => org.id !== ORG_EMPTY);
  assert.deepEqual(await selectBusinessStateOrganization({ prisma: fakePrisma(orgs), now: NOW }), { id: ORG_PILOT, reason: 'requested' });
});

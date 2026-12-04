'use strict';

/**
 * Choose the next organization for a Business State build.
 *
 * Priority, highest first:
 *
 * 1. Requested: a merchant opened the dashboard and saw a missing or stale
 *    picture (see businessStateDemand.request). Only organizations that still
 *    have a connected store qualify.
 * 2. First snapshot: an organization with a connected store but no current
 *    snapshot, i.e. a store that just connected. Oldest connection first.
 * 3. Due refresh: the current snapshot's valid_until has passed (or is null).
 *
 * Organizations with no connected store are never selected: there is nothing
 * to build a picture from, and selecting them blocked the queue. Every tier
 * skips organizations on a retry cooldown, so one organization that keeps
 * failing cannot hold the single per-tick slot.
 */

const demand = require('./businessStateDemand');

// Stores the scheduler can build from: connected stores with synchronized
// data. A store is 'syncing' for the whole of every routine refresh, and one
// in 'error' still holds its previously synchronized data, so both count.
// Matches the convention used by the coverage producer and the stall reaper.
// Excluded: inactive, deleted, redacted, disconnected, pending (no data yet).
//
// The first version used status 'active' only, which skipped Casa Carlini on
// every tick its routine sync happened to be running.
const CONNECTED_STORE_STATUSES = Object.freeze(['active', 'connected', 'syncing', 'error']);
const CONNECTED_STORE = { status: { in: CONNECTED_STORE_STATUSES } };
const CANDIDATE_WINDOW = 25;

async function organizationsWithConnectedStore(prisma, ids) {
  if (!ids.length) return new Set();
  const rows = await prisma.stores.findMany({
    where: { organization_id: { in: ids }, ...CONNECTED_STORE },
    select: { organization_id: true },
  });
  return new Set(rows.map((row) => row.organization_id));
}

/**
 * @returns {Promise<{ id: string, reason: 'requested'|'first_snapshot'|'due' } | null>}
 */
async function selectBusinessStateOrganization({ prisma, now = new Date() }) {
  const at = now.getTime();
  const ready = (id) => !demand.isCoolingDown(id, at);

  // 1. Requested by a merchant who is looking at the dashboard.
  const requested = demand.pendingRequests().filter(ready);
  if (requested.length) {
    const connected = await organizationsWithConnectedStore(prisma, requested);
    const id = requested.find((candidate) => connected.has(candidate));
    if (id) return { id, reason: 'requested' };
  }

  // 2. A connected store with no current snapshot yet.
  const firsts = await prisma.organizations.findMany({
    where: {
      business_states: { none: { is_current: true } },
      stores: { some: CONNECTED_STORE },
    },
    select: { id: true },
    orderBy: { created_at: 'asc' },
    take: CANDIDATE_WINDOW,
  });
  const first = firsts.map((row) => row.id).find(ready);
  if (first) return { id: first, reason: 'first_snapshot' };

  // 3. Expired snapshots, oldest expiry first.
  const due = await prisma.business_states.findMany({
    where: {
      is_current: true,
      OR: [{ valid_until: { lte: now } }, { valid_until: null }],
    },
    select: { organization_id: true },
    orderBy: [{ valid_until: 'asc' }],
    take: CANDIDATE_WINDOW,
  });
  const dueIds = [...new Set(due.map((row) => row.organization_id))].filter(ready);
  if (dueIds.length) {
    const connected = await organizationsWithConnectedStore(prisma, dueIds);
    const id = dueIds.find((candidate) => connected.has(candidate));
    if (id) return { id, reason: 'due' };
  }

  return null;
}

module.exports = { selectBusinessStateOrganization, CONNECTED_STORE, CONNECTED_STORE_STATUSES };

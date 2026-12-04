'use strict';

/**
 * Which organizations need a Business State build next, in-process.
 *
 * Two problems this solves (seen in production on 4 Dec 2026):
 *
 * 1. Starvation. The scheduler builds one organization per tick and always
 *    served expiring snapshots first, so a newly connected store only got its
 *    first snapshot when no snapshot anywhere was due. In on demand mode the
 *    scheduler runs only for a few minutes after someone uses Python, and
 *    those minutes went to refreshes. A live pilot store went 15+ hours with
 *    no snapshot.
 * 2. Head-of-line blocking. The "first snapshot" fallback picked the oldest
 *    organization without a current snapshot. Organizations with no store can
 *    never produce one, so the same empty organization was picked every time.
 *
 * `request` records that a merchant is looking at a missing or stale picture
 * right now, so that organization goes first. `noteAttempt` puts an
 * organization on a short cooldown after any attempt, so one organization that
 * cannot be built never blocks the queue.
 *
 * Process-local by design: a lost entry only means the organization waits for
 * the normal schedule, which is the behaviour before this module existed.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REQUESTS = 200;
const DEFAULT_COOLDOWN_MS = 10 * 60 * 1000;

const requested = new Map(); // organizationId -> requestedAt (ms)
const lastAttempt = new Map(); // organizationId -> attemptedAt (ms)

function cooldownMs(env = process.env) {
  const value = Number(env.BUSINESS_STATE_RETRY_COOLDOWN_MS);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_COOLDOWN_MS;
}

/** A merchant is waiting on this organization's picture. Idempotent. */
function request(organizationId, at = Date.now()) {
  if (typeof organizationId !== 'string' || !UUID.test(organizationId)) return false;
  if (!requested.has(organizationId) && requested.size >= MAX_REQUESTS) {
    // Drop the oldest request rather than growing without bound.
    const oldest = requested.keys().next().value;
    requested.delete(oldest);
  }
  if (!requested.has(organizationId)) requested.set(organizationId, at);
  return true;
}

/** Requested organizations, oldest request first. Does not remove them. */
function pendingRequests() {
  return [...requested.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id);
}

function isCoolingDown(organizationId, at = Date.now()) {
  const last = lastAttempt.get(organizationId);
  return typeof last === 'number' && at - last < cooldownMs();
}

/**
 * Record that a build was attempted, whatever the outcome. Clears the
 * organization's pending request: it was served. A successful build moves
 * valid_until 15 minutes ahead, so a 10-minute cooldown never delays a
 * legitimate refresh; a failing one stops being retried every tick.
 */
function noteAttempt(organizationId, at = Date.now()) {
  requested.delete(organizationId);
  lastAttempt.set(organizationId, at);
  if (lastAttempt.size > MAX_REQUESTS * 5) {
    const cutoff = at - cooldownMs();
    for (const [id, when] of lastAttempt) if (when < cutoff) lastAttempt.delete(id);
  }
}

function _reset() {
  requested.clear();
  lastAttempt.clear();
}

module.exports = {
  request,
  pendingRequests,
  isCoolingDown,
  noteAttempt,
  cooldownMs,
  _reset,
};

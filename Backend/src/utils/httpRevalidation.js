'use strict';

/**
 * Conditional revalidation for read-only endpoints the dashboard polls.
 *
 * Two dashboard pages poll their endpoint continuously: the command centre every
 * 60s and cart recovery every 15s. Both answered `Cache-Control: no-store`,
 * which forbids the browser from keeping the response at all — so every poll
 * re-sent the full JSON even when nothing had changed since the last one.
 *
 * `private, no-cache, must-revalidate` keeps the "ask the origin every time"
 * guarantee while permitting a *conditional* request: Express already emits a
 * weak ETag for every JSON body, so the browser sends `If-None-Match` and gets a
 * 304 with no body (about 150 bytes instead of the whole payload). `private`
 * keeps the response out of every shared cache, Cloudflare included.
 *
 * Never use this for responses that carry credentials, one-time grants, OAuth
 * tokens or money movement — those keep `no-store`.
 */
const REVALIDATE = 'private, no-cache, must-revalidate';

/**
 * Mark a response as revalidatable. Call on success paths only.
 *
 * Tolerates a response object with neither helper: several controller tests
 * drive handlers with a minimal `{ status, json }` res, and a cache header is
 * never worth throwing inside a response that is already being built.
 */
function revalidate(res) {
  if (typeof res?.set === 'function') res.set('Cache-Control', REVALIDATE);
  else if (typeof res?.setHeader === 'function') res.setHeader('Cache-Control', REVALIDATE);
  return res;
}

module.exports = { REVALIDATE, revalidate };

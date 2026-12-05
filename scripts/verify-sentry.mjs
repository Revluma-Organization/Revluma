#!/usr/bin/env node
/**
 * Verify a Sentry DSN actually works, before trusting it.
 *
 * The failure mode this exists for: a DSN that looks fine but points at the
 * wrong region. Sentry's ingestion is regional, so a key from eu.sentry.io
 * pasted into an app reporting to us.sentry.io (or the reverse) fails in a way
 * nothing surfaces — the SDK swallows its own transport errors by design, so
 * the app runs happily while every event is silently dropped. You would only
 * find out when you needed the reports and discovered the inbox empty.
 *
 * This posts a real envelope the same way the SDK does and reads the response,
 * so the answer is definitive rather than assumed.
 *
 *   node scripts/verify-sentry.mjs                    # validate shape only
 *   node scripts/verify-sentry.mjs --dsn <DSN>        # validate + send a test event
 *   node scripts/verify-sentry.mjs --dsn <DSN> --tag dashboard
 *
 * Exit codes: 0 = working, 1 = broken, 2 = nothing to check.
 */

const SENTRY_VERSION = '7';

function usage() {
  console.log(`
Verify that a Sentry DSN can receive events.

  node scripts/verify-sentry.mjs                     check SENTRY_DSN / VITE_SENTRY_DSN if set
  node scripts/verify-sentry.mjs --dsn <DSN>         check a specific DSN, send a test event
  node scripts/verify-sentry.mjs --quiet             only print the verdict

Options:
  --dsn <value>   DSN to verify instead of reading the environment
  --tag <name>    Label the test event (e.g. "api" or "dashboard")
  --quiet         Suppress the explanation, print PASS/FAIL only
`);
}

/** A DSN is https://<public_key>@<host>/<project_id>. Parse it or say why not. */
function parseDsn(dsn) {
  let url;
  try {
    url = new URL(dsn);
  } catch {
    return { ok: false, reason: 'not a URL — a DSN looks like https://abc123@o456.ingest.sentry.io/789' };
  }
  if (!url.username) {
    return { ok: false, reason: 'no public key — expected something before the @ sign' };
  }
  const projectId = url.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!projectId) {
    return { ok: false, reason: 'no project id — expected a number after the final slash' };
  }
  if (!/^\d+$/.test(projectId)) {
    return { ok: false, reason: `project id "${projectId}" is not numeric — did part of the DSN get truncated?` };
  }
  return {
    ok: true,
    key: url.username,
    host: url.host,
    projectId,
    // Sentry's ingestion host encodes the region: o<org>.ingest.us.sentry.io etc.
    region: /\.ingest\.([a-z]{2})\.sentry\.io$/i.exec(url.host)?.[1]?.toUpperCase() ?? 'unknown',
  };
}

function envelope(dsnParts, tag) {
  const eventId = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const header = JSON.stringify({ event_id: eventId, dsn: `https://${dsnParts.key}@${dsnParts.host}/${dsnParts.projectId}` });
  const item = JSON.stringify({ type: 'event' });
  const body = JSON.stringify({
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: 'javascript',
    level: 'error',
    logger: 'revluma-verify',
    message: `Revluma Sentry verification (${tag})`,
    tags: { source: 'verify-sentry-script', target: tag },
    fingerprint: ['revluma-sentry-verify'],
  });

  return { eventId, payload: `${header}\n${item}\n${body}\n` };
}

async function send(dsnParts, tag) {
  const { eventId, payload } = envelope(dsnParts, tag);
  const endpoint = `https://${dsnParts.host}/api/${dsnParts.projectId}/envelope/`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-sentry-envelope',
      'X-Sentry-Auth': `Sentry sentry_version=${SENTRY_VERSION}, sentry_key=${dsnParts.key}, sentry_client=revluma-verify/1.0`,
    },
    body: payload,
    signal: AbortSignal.timeout(15000),
  });

  const text = await response.text().catch(() => '');

  if (response.ok) return { ok: true, eventId, endpoint };

  // Translate the common rejections into something actionable rather than a
  // bare status code, because these are the four ways this actually fails.
  // 403 is the region trap, not usually a bad key. Sentry documents
  // "event submission rejected with_reason: ProjectId" as the signature of
  // sending an EU project's events to the US ingest host (or the reverse),
  // which is why this is listed first.
  const hint =
    response.status === 403
      ? `most often the wrong region, not a bad key. Events must go to the region the project lives in (${
          dsnParts.region === 'DE' ? 'this DSN is EU/de' : 'this DSN is US'
        }), and the error detail may say "with_reason: ProjectId". Re-copy the DSN from Project Settings \u2192 SDK Setup \u2192 Client Keys (DSN) instead of building it by hand \u2014 the copied value already carries the correct host. A brand-new project can also 403 for a minute while it provisions.`
      : response.status === 401
        ? 'the key was rejected as disabled. Check the project\u2019s Client Keys page.'
        : response.status === 404
          ? `project ${dsnParts.projectId} was not found on ${dsnParts.host}. This usually means the DSN is for ${dsnParts.region === 'US' ? 'EU' : 'US'} and you are sending to ${dsnParts.region}. Sentry is regional: re-copy the DSN from the right region\u2019s dashboard.`
          : `unexpected response. Body: ${text.slice(0, 300) || '(empty)'}`;

  return { ok: false, endpoint, status: response.status, hint };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) return usage(), process.exit(0);

  const quiet = args.includes('--quiet');
  const tagIndex = args.indexOf('--tag');
  const tag = tagIndex !== -1 ? args[tagIndex + 1] : 'default';
  const dsnIndex = args.indexOf('--dsn');
  const dsn = (dsnIndex !== -1 ? args[dsnIndex + 1] : process.env.SENTRY_DSN || process.env.VITE_SENTRY_DSN || '').trim();

  const say = (msg) => { if (!quiet) console.log(msg); };

  if (!dsn) {
    say('\nNo DSN found.');
    say('Set SENTRY_DSN (backend) or VITE_SENTRY_DSN (dashboard), or pass --dsn <value>.');
    say('Reporting is inert until one is configured — nothing is broken, it is simply off.\n');
    process.exit(2);
  }

  const parts = parseDsn(dsn);
  if (!parts.ok) {
    console.error(`\nFAIL  The DSN is malformed: ${parts.reason}\n`);
    process.exit(1);
  }

  say(`\nSentry DSN`);
  say(`  host       ${parts.host}  (region: ${parts.region})`);
  say(`  project    ${parts.projectId}`);
  say(`  public key ${parts.key.slice(0, 8)}…`);
  say(`\nSending a test event (tag: ${tag})…`);

  let result;
  try {
    result = await send(parts, tag);
  } catch (error) {
    console.error(`\nFAIL  Could not reach ${parts.host}`);
    console.error(`      ${error.message}`);
    console.error(`      Check network access, or that the host in the DSN is spelled correctly.\n`);
    process.exit(1);
  }

  if (!result.ok) {
    console.error(`\nFAIL  Sentry rejected the event (HTTP ${result.status})`);
    console.error(`      ${result.hint}\n`);
    process.exit(1);
  }

  console.log(quiet ? 'PASS' : `\nPASS  Sentry accepted the event.`);
  if (!quiet) {
    console.log(`\nEvent id: ${result.eventId}`);
    console.log(`\nOpen the project in Sentry and look for "Revluma Sentry verification (${tag})".`);
    console.log(`It appears within a few seconds. If you can see it, this DSN is good.\n`);
  }
}

main().catch((error) => {
  console.error(`\nFAIL  ${error.message}\n`);
  process.exit(1);
});

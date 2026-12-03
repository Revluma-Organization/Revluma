#!/usr/bin/env node
/**
 * Is Revluma working for every live merchant? Run before and after a release.
 *
 *   ADMIN_API_KEY=... node scripts/merchant-health.js                 all workspaces
 *   ADMIN_API_KEY=... node scripts/merchant-health.js matsilver       search (name, email, shop)
 *   ADMIN_API_KEY=... node scripts/merchant-health.js --save before.json
 *   ADMIN_API_KEY=... node scripts/merchant-health.js --compare before.json
 *
 * Reads GET /api/v1/admin/merchants and /admin/merchants/:id (root admin key).
 * --compare exits 1 when any check got worse since the saved run, so a
 * release that broke something for a live store is caught in seconds.
 *
 * Options: --api <url> (default API_URL or https://api.getrevluma.com),
 *          --all (include workspaces with no store), --json.
 */
'use strict';

const fs = require('fs');

const LEVELS = { ok: 0, info: 0, pending: 1, warn: 2, fail: 3 };
const MARK = { ok: 'OK  ', info: 'OK  ', pending: 'WAIT', warn: 'WARN', fail: 'FAIL' };

function parseArgs(argv) {
  const args = { api: process.env.API_URL || 'https://api.getrevluma.com', search: null, save: null, compare: null, all: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--api') args.api = argv[++i];
    else if (arg === '--save') args.save = argv[++i];
    else if (arg === '--compare') args.compare = argv[++i];
    else if (arg === '--all') args.all = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (!arg.startsWith('--')) args.search = arg;
  }
  args.api = String(args.api || '').replace(/\/+$/, '').replace(/\/api\/v1$/, '');
  return args;
}

async function getJson(url, key) {
  const response = await fetch(url, { headers: { 'x-admin-key': key, accept: 'application/json' } });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = body?.error || `HTTP ${response.status}`;
    throw new Error(`${url.replace(/\?.*$/, '')}: ${reason}`);
  }
  return body?.data;
}

/** Checks that got worse between two runs (by workspace id and check id). */
function regressions(before, after) {
  const index = new Map();
  for (const merchant of before.merchants || []) {
    for (const c of merchant.checks || []) index.set(`${merchant.id} ${c.id}`, c);
  }
  const worse = [];
  for (const merchant of after.merchants || []) {
    for (const c of merchant.checks || []) {
      const previous = index.get(`${merchant.id} ${c.id}`);
      if (previous && (LEVELS[c.level] ?? 0) > (LEVELS[previous.level] ?? 0)) {
        worse.push({ workspace: merchant.name, check: c.id, from: previous.level, to: c.level, message: c.message });
      }
    }
  }
  return worse;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 17).map((l) => l.replace(/^ \* ?/, '')).join('\n'));
    return 0;
  }
  const key = process.env.ADMIN_API_KEY;
  if (!key) {
    console.error('Set ADMIN_API_KEY (the root admin key from Render).');
    return 2;
  }

  const query = new URLSearchParams({ limit: '200' });
  if (args.search) query.set('q', args.search);
  const list = await getJson(`${args.api}/api/v1/admin/merchants?${query}`, key);
  const merchants = (list?.merchants || []).filter((m) => args.all || args.search || (Array.isArray(m.stores) && m.stores.length));

  const run = { generated_at: new Date().toISOString(), api: args.api, merchants: [] };
  for (const merchant of merchants) {
    const snapshot = await getJson(`${args.api}/api/v1/admin/merchants/${merchant.id}`, key);
    run.merchants.push({
      id: merchant.id,
      name: merchant.company_name || merchant.owner_email || merchant.id,
      owner: merchant.owner_email || null,
      stores: (snapshot.stores || []).map((s) => s.shop_domain),
      verdict: snapshot.verdict,
      checks: snapshot.checks,
      findings: snapshot.findings?.summary || [],
      activity_7d: snapshot.activity?.active_days_7d ?? 0,
      errors: (snapshot.errors || []).slice(0, 5).map((e) => ({ at: e.created_at, kind: e.kind, name: e.name, path: e.path, detail: e.detail })),
    });
  }

  if (args.save) fs.writeFileSync(args.save, `${JSON.stringify(run, null, 2)}\n`);

  let worse = [];
  if (args.compare) {
    const before = JSON.parse(fs.readFileSync(args.compare, 'utf8'));
    worse = regressions(before, run);
  }

  if (args.json) {
    console.log(JSON.stringify({ ...run, regressions: worse }, null, 2));
  } else {
    if (!run.merchants.length) console.log('No workspaces with a connected store yet (use --all to list every workspace).');
    for (const merchant of run.merchants) {
      const open = merchant.findings.filter((f) => f.status === 'open').reduce((n, f) => n + f.count, 0);
      const resolved = merchant.findings.reduce((n, f) => n + (f.resolved || 0), 0);
      console.log(`\n${merchant.name}  [${merchant.verdict.replace(/_/g, ' ')}]`);
      console.log(`  ${merchant.owner || ''}  ${merchant.stores.join(', ')}`);
      console.log(`  findings: ${open} open, ${resolved} resolved · active ${merchant.activity_7d} of the last 7 days`);
      for (const c of merchant.checks) console.log(`  ${MARK[c.level] || c.level}  ${c.message}`);
      for (const e of merchant.errors) console.log(`  error ${e.at}  ${e.kind} ${e.name} ${e.path || ''} ${e.detail?.status || ''}`);
    }
    if (args.compare) {
      console.log(worse.length ? `\n${worse.length} check(s) got worse since ${args.compare}:` : `\nNothing got worse since ${args.compare}.`);
      for (const w of worse) console.log(`  ${w.workspace}: ${w.check} ${w.from} -> ${w.to}  ${w.message}`);
    }
  }
  return worse.length ? 1 : 0;
}

if (require.main === module) {
  main().then((code) => process.exit(code)).catch((error) => {
    console.error(error.message || error);
    process.exit(2);
  });
}

module.exports = { parseArgs, regressions };

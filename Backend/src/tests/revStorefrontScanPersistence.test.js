'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Allow pure-Node unit tests to load revController cleanly even in sandbox
// environments where Prisma query-engine binaries cannot download.
const dbPath = require.resolve('../configs/database');
if (!require.cache[dbPath]) {
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: { prisma: {} },
  };
}
const { persistScanResult } = require('../services/publicStorefrontScanService');
const {
  _boundedResultForPersistence,
  _boundedStorefrontReview,
} = require('../controller/revController');

function sampleScanV2(domain = 'alpha-store.com') {
  return {
    version: 2,
    scan_id: 'alpha-store-1234abcd',
    share_url: 'https://getrevluma.com/scan/alpha-store-1234abcd',
    og_image_url: 'https://getrevluma.com/api/v1/public/store-scan/alpha-store-1234abcd/og',
    scanned_at: '2026-12-03T12:00:00Z',
    is_sample: false,
    persisted: true,
    store: {
      domain,
      origin: `https://${domain}`,
      title: 'Alpha Store',
      is_shopify: true,
      currency: 'USD',
      country: 'US',
      ttfb_ms: 215,
    },
    score: 79,
    score_band: 'needs_attention',
    pillars: {
      checkout_cart: 100,
      speed_scripts: 72,
      links_traffic: 86,
      catalog_margin: 80,
      trust_ai: 86,
    },
    summary: { critical: 0, warning: 3, pass: 5, skipped: 0, total_checks: 8 },
    diagnostics: {
      cart_probe: { status: 'verified', add_status: 200, cart_status: 200, cart_item_count: 1, checkout_handoff_status: 302 },
    },
    checks: Array.from({ length: 45 }, (_, i) => ({
      id: `check_${i}`,
      pillar: 'speed_scripts',
      category: 'Speed & Scripts',
      status: i === 0 ? 'warning' : 'pass',
      title: `Check ${i}`,
    })),
    compare_report: {
      version: 2,
      scan_id: 'rival-store-9999eeee',
      store: { domain: 'rival-store.com' },
      score: 91,
      score_band: 'healthy',
      pillars: { checkout_cart: 100, speed_scripts: 92, links_traffic: 100, catalog_margin: 90, trust_ai: 88 },
      summary: { critical: 0, warning: 1, pass: 7, skipped: 0, total_checks: 8 },
      checks: [],
      compare_report: { shouldBeStripped: true },
    },
  };
}

test('_boundedStorefrontReview caps arrays, strips compare recursion, and preserves remediation/delta/telemetry', () => {
  const oversized = 'x'.repeat(8000);
  const scan = {
    ...sampleScanV2(),
    score_delta: {
      previous_scan_id: 'glowlab-old1',
      previous_score: 68,
      score_delta: 11,
      previous_scanned_at: '2026-11-28T10:00:00Z',
      resolved_checks: ['2 broken routes fixed'],
      new_issues: [],
    },
    remediation_plan: {
      summary: '2 items prioritized',
      items: Array.from({ length: 12 }, (_, idx) => ({
        rank: idx + 1, check_id: `chk_${idx}`, priority: 'high', title: `Fix ${idx}`, surface: 'theme.liquid', fix: 'Update tag',
      })),
      artifacts: { redirects_csv: oversized },
    },
  };
  const bounded = _boundedStorefrontReview({
    kind: 'competitor',
    stores: Array.from({ length: 8 }, (_, idx) => ({ label: `s${idx}`, name: `Store ${idx}`, url: `https://s${idx}.com` })),
    scan_v2: scan,
    correlated_telemetry: {
      period_label: 'Last 30 days',
      sessions: 12500,
      add_to_cart_rate: 0.084,
      checkout_completion_rate: 0.51,
      session_conversion_rate: 0.024,
      devices: [{ device: 'mobile', sessions: 9000, add_to_cart_rate: 0.07, conversion_rate: 0.018 }],
      open_findings: [{ title: 'Checkout funnel drop', severity: 'high' }],
    },
    media: Array.from({ length: 20 }, (_, i) => ({ kind: 'image', label: `img${i}` })),
    model_status: 'ok',
    duration_ms: 1450,
  });

  assert.equal(bounded.stores.length, 4);
  assert.equal(bounded.media.length, 12);
  assert.equal(bounded.scan_v2.checks.length, 30);
  assert.equal(bounded.scan_v2.score, 79);
  assert.equal(bounded.scan_v2.compare_report.score, 91);
  assert.equal(bounded.scan_v2.compare_report.compare_report, undefined);
  assert.equal(bounded.scan_v2.score_delta.score_delta, 11);
  assert.equal(bounded.scan_v2.remediation_plan.items.length, 8);
  assert.equal(bounded.scan_v2.remediation_plan.artifacts.redirects_csv.length, 6000);
  assert.equal(bounded.correlated_telemetry.sessions, 12500);
  assert.equal(bounded.correlated_telemetry.devices.length, 1);
});

test('_boundedResultForPersistence preserves storefront_review for SSE final & history', () => {
  const payload = _boundedResultForPersistence({
    response_type: 'analysis',
    text: '## Storefront review',
    read_only: true,
    storefront_review: {
      kind: 'own',
      stores: [{ label: 'yours', url: 'https://alpha-store.com', score: 79 }],
      scan_v2: sampleScanV2(),
    },
  });

  assert.ok(payload.storefront_review);
  assert.equal(payload.storefront_review.scan_v2.scan_id, 'alpha-store-1234abcd');
  assert.equal(payload.storefront_review.scan_v2.pillars.checkout_cart, 100);
});

test('persistScanResult writes v2 report into public_storefront_scans and fails open', async () => {
  const writes = [];
  const saved = await persistScanResult(sampleScanV2(), null, {
    prismaClient: {
      public_storefront_scans: {
        create: async (args) => {
          writes.push(args.data);
          return args.data;
        },
      },
    },
  });
  assert.equal(saved, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].id, 'alpha-store-1234abcd');
  assert.equal(writes[0].report_version, 2);
  assert.equal(writes[0].warning_count, 3);

  const failedOpen = await persistScanResult(sampleScanV2(), null, {
    prismaClient: {
      public_storefront_scans: {
        create: async () => { throw new Error('db timeout'); },
      },
    },
  });
  assert.equal(failedOpen, false);
});

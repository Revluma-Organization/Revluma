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

test('_boundedStorefrontReview caps arrays and strips nested compare recursion', () => {
  const bounded = _boundedStorefrontReview({
    kind: 'competitor',
    stores: Array.from({ length: 8 }, (_, idx) => ({ label: `s${idx}`, name: `Store ${idx}`, url: `https://s${idx}.com` })),
    scan_v2: sampleScanV2(),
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

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeStoreDomain,
  isPrivateIp,
  buildScanId,
  scanPublicStorefront,
  getPersistedScanReport,
  sampleScanReport,
} = require('../services/publicStorefrontScanService');

const {
  ScopedCookieJar,
  parseAsyncLoadUrls,
  analyzeHeadAndMedia,
  analyzePdpHtml,
  analyzeStructuredAndAi,
  runSafeCartAndCheckoutProbe,
} = require('../services/storefrontScanner/probes');

const { classifyExternalScripts } = require('../services/storefrontScanner/signatures');

const PUBLIC_DNS = async () => [{ address: '23.227.38.65', family: 4 }];

test('parseAsyncLoadUrls and classifyExternalScripts identify legacy ScriptTags and known Shopify vendors', () => {
  const html = `
    <script>
      function asyncLoad() {
        var urls = ["https:\\/\\/cdn.privy.io\\/assets\\/widget.js?shop=demo.myshopify.com", "https://load.sumo.com/", "https://cdn.shopify.com/extensions/foo.js"];
        for (var i = 0; i < urls.length; i++) {}
      }
    </script>
  `;
  const urls = parseAsyncLoadUrls(html);
  assert.equal(urls.length, 3);
  assert.ok(urls[0].includes('cdn.privy.io'));

  const classified = classifyExternalScripts(
    [
      { host: 'cdn.privy.io', count: 1, sample_url: 'https://cdn.privy.io/widget.js' },
      { host: 'static.klaviyo.com', count: 1, sample_url: 'https://static.klaviyo.com/onsite/js/klaviyo.js' },
      { host: 'connect.facebook.net', count: 1, sample_url: 'https://connect.facebook.net/en_US/fbevents.js' },
    ],
    urls,
  );
  assert.equal(classified[0].vendor, 'Privy');
  assert.equal(classified[0].in_async_load, true);
  assert.equal(classified[0].is_ad_pixel, false);
  assert.equal(classified[1].vendor, 'Klaviyo');
  assert.equal(classified[2].is_ad_pixel, true);
});

test('analyzeHeadAndMedia catches synchronous <head> scripts, lazy-loaded hero images, and zoom-locked viewport', () => {
  const html = `
    <html>
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
        <script src="https://cdn.optimizely.com/js/12345.js"></script>
        <script src="https://static.klaviyo.com/async.js" defer></script>
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">
      </head>
      <body>
        <img src="/assets/logo.png" width="48" height="24" alt="Brand">
        <img src="https://cdn.shopify.com/s/files/hero-banner.jpg" loading="lazy" alt="Hero">
      </body>
    </html>
  `;
  const audit = analyzeHeadAndMedia(html, 'demo.myshopify.com');
  assert.equal(audit.head_blocking_script_count, 1);
  assert.equal(audit.missing_fonts_preconnect, true);
  assert.equal(audit.viewport_locks_zoom, true);
  assert.equal(audit.hero_lazy_loaded, true);
  assert.equal(audit.hero_missing_fetchpriority, true);
  assert.equal(audit.images_missing_dimensions, 1);
});

test('analyzePdpHtml detects dropdown-only variants, absent express wallets, and Product JSON-LD price mismatch', () => {
  const pdpHtml = `
    <html>
      <head>
        <script type="application/ld+json">
          {"@type":"Product","name":"Leather Weekender","offers":{"@type":"Offer","price":"140.00"}}
        </script>
      </head>
      <body>
        <form action="/cart/add" method="post">
          <select name="id"><option value="111">Tan</option></select>
          <button type="submit" name="add">Add to cart</button>
        </form>
      </body>
    </html>
  `;
  const audit = analyzePdpHtml(pdpHtml, 'https://demo.myshopify.com/products/weekender', {
    variants: [{ price: '195.00' }],
  });
  assert.equal(audit.has_atc_form, true);
  assert.equal(audit.dropdown_only_variants, true);
  assert.equal(audit.has_express_wallet, false);
  assert.equal(audit.product_json_ld_valid, false);
  assert.ok(audit.product_json_ld_missing.includes('offers.priceCurrency'));
  assert.equal(audit.product_json_ld_price_mismatch, true);
});

test('analyzeStructuredAndAi detects default Shopify /llms.txt vs customized /llms.txt and robots disallow', () => {
  const defaultLlms = { status: 200, text: '# Demo Store\n\nPowered by Shopify. Browse our online store.' };
  const customLlms = {
    status: 200,
    text: '# Demo Store Catalog Guide\n\nFlagship categories:\n- https://demo.myshopify.com/collections/bags\n- https://demo.myshopify.com/products/weekender\nFree US shipping over 100 and 30-day returns.',
  };
  const aiDefault = analyzeStructuredAndAi({ homeHtml: '<html></html>', pdpAudits: [], llmsRes: defaultLlms, robotsRes: { status: 200, text: 'User-agent: *\nAllow: /' } });
  assert.equal(aiDefault.llms_txt_present, true);
  assert.equal(aiDefault.llms_txt_customized, false);

  const aiCustom = analyzeStructuredAndAi({ homeHtml: '<html></html>', pdpAudits: [], llmsRes: customLlms, robotsRes: { status: 200, text: 'User-agent: *\nDisallow: /' } });
  assert.equal(aiCustom.llms_txt_customized, true);
  assert.equal(aiCustom.robots_blocks_storefront, true);
});

test('runSafeCartAndCheckoutProbe completes anonymous add -> verify -> checkout handoff -> cart clear cleanly', async () => {
  const jar = new ScopedCookieJar('demo.myshopify.com');
  const calls = [];
  const fetchWithJar = async (url, init = {}) => {
    calls.push({ url, method: init.method, cookie: jar.headerForHost('demo.myshopify.com') });
    if (url.endsWith('/cart/add.js')) {
      const headers = new Map([['set-cookie', 'cart=abc123; Path=/; HttpOnly']]);
      jar.ingestFromHeaders(headers, 'demo.myshopify.com');
      return { ok: true, status: 200, headers, text: async () => JSON.stringify({ items: [{ id: 101, quantity: 1 }] }) };
    }
    if (url.endsWith('/cart.js')) {
      assert.ok(jar.headerForHost('demo.myshopify.com').includes('cart=abc123'));
      return { ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify({ item_count: 1 }) };
    }
    if (url.endsWith('/checkout')) {
      return {
        ok: false,
        status: 302,
        finalUrl: url,
        headers: new Map([['location', 'https://demo.myshopify.com/checkouts/cn/c1-xyz']]),
        text: async () => '',
      };
    }
    if (url.endsWith('/cart/clear.js')) {
      return { ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify({ item_count: 0 }) };
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const probe = await runSafeCartAndCheckoutProbe({
    origin: 'https://demo.myshopify.com',
    candidate: { variant_id: 101, product_handle: 'daypack', product_title: 'Daypack', price: '49.00' },
    fetchWithJar,
  });

  assert.equal(probe.status, 'verified');
  assert.equal(probe.cart_verified, true);
  assert.equal(probe.cart_item_count, 1);
  assert.equal(probe.checkout_handoff_status, 302);
  assert.equal(probe.checkout_url_matched, true);
  assert.equal(probe.cleaned_up, true);
  assert.deepEqual(calls.map(c => c.url.split('.com')[1]), ['/cart/add.js', '/cart.js', '/checkout', '/cart/clear.js']);
});

test('scanPublicStorefront executes full v2 pipeline, handles competitor comparison, and persists cleanly', async () => {
  let savedRecord = null;
  const mockPrisma = {
    public_storefront_scans: {
      create: async ({ data }) => {
        savedRecord = data;
        return data;
      },
      findUnique: async ({ where }) => (savedRecord && savedRecord.id === where.id ? savedRecord : null),
    },
  };

  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const headers = new Map([['x-shopid', '888111']]);
    if (u === 'https://alpha-brand.com/') {
      return {
        ok: true,
        status: 200,
        headers,
        text: async () => `
          <html>
            <head>
              <meta name="viewport" content="width=device-width,initial-scale=1">
              <title>Alpha Brand</title>
              <script>window.Shopify = window.Shopify || {}; Shopify.shop = "alpha-brand-live.myshopify.com";</script>
              <script src="https://cdn.privy.io/widget.js"></script>
              <script>function asyncLoad() { var urls = ["https://cdn.privy.io/widget.js"]; }</script>
            </head>
            <body>
              <img src="https://cdn.shopify.com/hero.jpg" loading="lazy" alt="Hero">
              <a href="/pages/shipping-and-returns">Shipping</a>
              <a href="/products/dead-hoodie">Hoodie</a>
            </body>
          </html>
        `,
      };
    }
    if (u === 'https://beta-rival.com/') {
      return {
        ok: true,
        status: 200,
        headers,
        text: async () => `
          <html>
            <head>
              <meta name="viewport" content="width=device-width,initial-scale=1">
              <link rel="canonical" href="https://beta-rival.com/">
              <meta property="og:title" content="Beta Rival">
              <meta property="og:image" content="https://cdn.shopify.com/og.jpg">
              <script type="application/ld+json">{"@type":"Organization","name":"Beta Rival"}</script>
              <title>Beta Rival</title>
            </head>
            <body>
              <img src="https://cdn.shopify.com/hero-beta.jpg" width="1200" height="600" fetchpriority="high" alt="Hero">
              <a href="/products/live-bottle">Bottle</a>
            </body>
          </html>
        `,
      };
    }
    if (u.startsWith('https://cdn.privy.io/')) {
      return { ok: false, status: 404, headers: new Map(), text: async () => '' };
    }
    if (u.includes('/products.json')) {
      const isAlpha = u.includes('alpha-brand.com');
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => JSON.stringify({
          products: [
            {
              id: 10,
              title: isAlpha ? 'Alpha Tee' : 'Live Bottle',
              handle: isAlpha ? 'alpha-tee' : 'live-bottle',
              body_html: 'Full spec description that gives customers clarity on sizing, materials, care, shipping and returns guarantee.',
              images: [{ id: 1 }],
              variants: [{ id: isAlpha ? 777 : 888, title: 'M', price: '45.00', available: true }],
            },
          ],
        }),
      };
    }
    if (u.includes('/products/alpha-tee')) {
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => '<form action="/cart/add"><input name="id" value="777"><button type="submit">Add</button></form>',
      };
    }
    if (u.includes('/products/live-bottle')) {
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => `
          <script type="application/ld+json">{"@type":"Product","offers":{"price":"45.00","priceCurrency":"USD","availability":"https://schema.org/InStock"}}</script>
          <form action="/cart/add">
            <fieldset><input type="radio" name="id" value="888"></fieldset>
            <button type="submit">Add</button>
            <shop-pay-wallet-button></shop-pay-wallet-button>
          </form>
          <p>Free shipping over 75 and 30-day returns.</p>
        `,
      };
    }
    if (u.includes('/cart/add.js')) {
      if (u.includes('alpha-brand.com')) {
        return { ok: false, status: 422, headers: new Map(), text: async () => JSON.stringify({ status: 422, description: 'Selling plan missing' }) };
      }
      return { ok: true, status: 200, headers: new Map([['set-cookie', 'cart=live1']]), text: async () => JSON.stringify({ items: [{ id: 888 }] }) };
    }
    if (u.includes('/cart.js')) return { ok: true, status: 200, headers: new Map(), text: async () => JSON.stringify({ item_count: 1 }) };
    if (u.includes('/checkout')) return { ok: false, status: 302, headers: new Map([['location', 'https://beta-rival.com/checkouts/cn/abc']]), text: async () => '' };
    if (u.includes('/cart/clear.js')) return { ok: true, status: 200, headers: new Map(), text: async () => '{}' };
    if (u.includes('/policies/') || u.includes('/pages/shipping-and-returns')) {
      return { ok: true, status: 200, headers: new Map(), text: async () => 'Detailed shipping and return terms for shoppers. '.repeat(8) };
    }
    if (u.includes('/products/dead-hoodie') && init.method === 'HEAD') {
      return { ok: false, status: 404, headers: new Map(), text: async () => '' };
    }
    if (u.endsWith('/llms.txt')) {
      if (u.includes('beta-rival.com')) {
        return { ok: true, status: 200, headers: new Map(), text: async () => '# Beta Rival\nExplore /products/live-bottle and /collections/all with free shipping policies and FAQ details for buyers.' };
      }
      return { ok: false, status: 404, headers: new Map(), text: async () => 'Not found' };
    }
    if (u.endsWith('/robots.txt')) return { ok: true, status: 200, headers: new Map(), text: async () => 'User-agent: *\nAllow: /' };
    if (u.endsWith('/sitemap.xml')) return { ok: false, status: 404, headers: new Map(), text: async () => '' };
    return { ok: true, status: 200, headers: new Map(), text: async () => '' };
  };

  const report = await scanPublicStorefront('alpha-brand.com', {
    compareDomain: 'beta-rival.com',
    fetchImpl: mockFetch,
    lookup: PUBLIC_DNS,
    prismaClient: mockPrisma,
  });

  assert.equal(report.version, 2);
  assert.equal(report.persisted, true);
  assert.equal(report.store.domain, 'alpha-brand.com');
  assert.equal(report.store.myshopify_domain, 'alpha-brand-live.myshopify.com');
  assert.match(report.scan_id, /^alpha-brand-[a-f0-9]{8}$/);
  assert.ok(report.pillars && typeof report.pillars.checkout_cart === 'number');
  assert.ok(report.checks.some(c => c.id === 'ghost_app_scripts' && c.status === 'critical'));
  assert.ok(report.checks.some(c => c.id === 'broken_internal_links' && c.status === 'critical'));
  assert.ok(report.checks.some(c => c.id === 'hero_lcp_lazy_load' && c.status === 'warning'));
  assert.ok(report.compare_report);
  assert.ok(report.compare_report.score > report.score);

  const fetched = await getPersistedScanReport(report.scan_id, { prismaClient: mockPrisma });
  assert.equal(fetched.store.domain, 'alpha-brand.com');
  assert.equal(fetched.compare_report.store.domain, 'beta-rival.com');

  const sampleFetched = await getPersistedScanReport('sample-storefront-audit', { prismaClient: mockPrisma });
  assert.equal(sampleFetched.is_sample, true);
  assert.equal(sampleScanReport().version, 2);
});

test('getPersistedScanReport validates scan IDs and returns clean 404 when missing', async () => {
  await assert.rejects(() => getPersistedScanReport('../etc/passwd'), err => err.httpStatus === 400);
  const emptyPrisma = { public_storefront_scans: { findUnique: async () => null } };
  await assert.rejects(() => getPersistedScanReport('unknown-scan-1234', { prismaClient: emptyPrisma }), err => err.httpStatus === 404);
  assert.equal(isPrivateIp('192.168.1.1'), true);
  assert.match(buildScanId('www.Allbirds.com'), /^allbirds-[a-f0-9]{8}$/);
  assert.equal(normalizeStoreDomain('https://MyStore.myshopify.com/pages/test'), 'mystore.myshopify.com');
});

test('publicScanRoute exposes CORS, POST /store-scan sample audit, and GET /store-scan/:scanId', async () => {
  const express = require('express');
  const http = require('http');
  const publicScanRoute = require('../route/publicScanRoute');

  const app = express();
  app.use('/api/v1/public', publicScanRoute);

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1/public`;

  try {
    const postRes = await fetch(`${baseUrl}/store-scan`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sample: true }),
    });
    assert.equal(postRes.status, 200);
    assert.equal(postRes.headers.get('access-control-allow-origin'), '*');
    const postBody = await postRes.json();
    assert.equal(postBody.success, true);
    assert.equal(postBody.scan_id, 'sample-storefront-audit');
    assert.equal(postBody.report.is_sample, true);

    const getSample = await fetch(`${baseUrl}/store-scan/sample-storefront-audit`);
    assert.equal(getSample.status, 200);
    const sampleBody = await getSample.json();
    assert.equal(sampleBody.report.store.domain, 'northbound-goods.myshopify.com');

    const badGet = await fetch(`${baseUrl}/store-scan/INVALID_SCAN_ID!!`);
    assert.equal(badGet.status, 400);
    const badBody = await badGet.json();
    assert.equal(badBody.error_code, 'INVALID_SCAN_ID');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('bandwidth caps bound a scan: products.json is paged, bodies are truncated, deep PDP fetches are skipped', async () => {
  const requested = [];
  const heavyProducts = JSON.stringify({
    products: [{
      id: 1,
      title: 'Heavy Tee',
      handle: 'heavy-tee',
      body_html: 'y'.repeat(900_000),
      images: [{ id: 1 }],
      variants: [{ id: 42, title: 'M', price: '20.00', available: true }],
    }],
  });

  const fetchImpl = async (u, init = {}) => {
    const url = String(u);
    requested.push({ url, method: String(init.method || 'GET').toUpperCase() });
    if (url === 'https://heavy-brand.com/') {
      return {
        ok: true,
        status: 200,
        headers: new Map(),
        text: async () => `<html><head><title>Heavy Brand</title><script src="https://cdn.shopify.com/s/files/1/heavy.js"></script><script>Shopify.shop = "heavy-brand.myshopify.com";</script></head><body><a href="/products/heavy-tee">Tee</a>${'x'.repeat(700_000)}</body></html>`,
      };
    }
    if (url.includes('/products.json')) {
      return { ok: true, status: 200, headers: new Map(), text: async () => heavyProducts };
    }
    if (url.includes('/policies/')) {
      return { ok: true, status: 200, headers: new Map(), text: async () => 'Policy text. '.repeat(50) };
    }
    return { ok: true, status: 200, headers: new Map(), text: async () => '' };
  };

  const report = await scanPublicStorefront('heavy-brand.com', { fetchImpl, lookup: PUBLIC_DNS });

  assert.ok(report, 'scan still produces a report');
  // Products are paged at 100 instead of 250: same signal, ~60% less JSON.
  const urls = requested.map((r) => r.url);
  assert.ok(
    urls.some((u) => u.includes('/products.json?limit=100')),
    `expected a paged products.json request, got ${JSON.stringify(urls.filter((u) => u.includes('products')))}`,
  );
  assert.ok(!urls.some((u) => u.includes('/products.json?limit=250')));
  // The homepage + products.json alone blow the 1.2 MB soft budget, so no PDP
  // *document* (up to 400 KB each) is downloaded. A HEAD link check is fine:
  // it costs headers, not a body.
  const pdpBodyFetches = requested.filter(
    (r) => r.url.includes('/products/heavy-tee') && r.method !== 'HEAD',
  );
  assert.deepEqual(
    pdpBodyFetches,
    [],
    'PDP bodies must not be downloaded once the soft budget is spent',
  );
});

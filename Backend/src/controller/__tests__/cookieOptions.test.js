const assert = require('assert');
const { buildCookieOptions, isProductionLikeEnvironment } = require('../../utils/cookieOptions');

function run() {
  assert.strictEqual(isProductionLikeEnvironment({ NODE_ENV: 'production' }), true);
  assert.strictEqual(isProductionLikeEnvironment({ RENDER: 'true' }), true);
  assert.strictEqual(isProductionLikeEnvironment({ VERCEL: '1' }), true);
  assert.strictEqual(isProductionLikeEnvironment({ NODE_ENV: 'development' }), false);

  const options = buildCookieOptions({ headers: { 'x-forwarded-proto': 'https' } }, { path: '/' });
  assert.strictEqual(options.secure, true);
  assert.strictEqual(options.sameSite, 'none');
  assert.strictEqual(options.path, '/');

  const localOptions = buildCookieOptions({ headers: {} }, { path: '/' });
  assert.strictEqual(localOptions.secure, false);
  assert.strictEqual(localOptions.sameSite, 'lax');

  // Through the first-party API domain the cookie is same-site with the app:
  // Safari keeps it, and Lax is enough.
  const previousRender = process.env.RENDER;
  process.env.RENDER = 'true';
  try {
    const firstParty = buildCookieOptions({ headers: { host: 'api.getrevluma.com' } });
    assert.strictEqual(firstParty.secure, true);
    assert.strictEqual(firstParty.sameSite, 'lax');
    assert.strictEqual(buildCookieOptions({ headers: { host: 'API.getrevluma.com:443' } }).sameSite, 'lax');

    const renderHost = buildCookieOptions({ headers: { host: 'revluma-backend-lqve.onrender.com' } });
    assert.strictEqual(renderHost.secure, true);
    assert.strictEqual(renderHost.sameSite, 'none');
    // Lookalike hosts are not first-party.
    assert.strictEqual(buildCookieOptions({ headers: { host: 'api.getrevluma.com.evil.test' } }).sameSite, 'none');
    assert.strictEqual(buildCookieOptions({ headers: { host: 'evilapi.getrevluma.com' } }).sameSite, 'none');
  } finally {
    if (previousRender === undefined) delete process.env.RENDER;
    else process.env.RENDER = previousRender;
  }

  // Shopify returns the merchant to the hostname that set the state cookies.
  const { redirectUriForRequest } = require('../../utils/shopify');
  const configured = 'https://revluma-backend-lqve.onrender.com/api/v1/shopify/callback';
  assert.strictEqual(
    redirectUriForRequest(configured, { headers: { host: 'api.getrevluma.com' } }),
    'https://api.getrevluma.com/api/v1/shopify/callback'
  );
  assert.strictEqual(redirectUriForRequest(configured, { headers: { host: 'revluma-backend-lqve.onrender.com' } }), configured);
  assert.strictEqual(redirectUriForRequest(configured, { headers: { host: 'attacker.example' } }), configured);
  assert.strictEqual(redirectUriForRequest(configured, null), configured);

  console.log('cookieOptions tests passed');
}

run();

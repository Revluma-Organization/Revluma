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
  const { redirectUriForRequest, callbackHosts } = require('../../utils/shopify');
  const env = { BACKEND_URL: 'https://revluma-backend-lqve.onrender.com' };
  const viaRender = { headers: { host: 'revluma-backend-lqve.onrender.com' } };
  const viaApi = { headers: { host: 'api.getrevluma.com' } };
  for (const configured of [
    'https://api.getrevluma.com/api/v1/shopify/callback',
    'https://revluma-backend-lqve.onrender.com/api/v1/shopify/callback',
  ]) {
    assert.strictEqual(redirectUriForRequest(configured, viaApi, env), 'https://api.getrevluma.com/api/v1/shopify/callback');
    assert.strictEqual(redirectUriForRequest(configured, viaRender, env), 'https://revluma-backend-lqve.onrender.com/api/v1/shopify/callback');
    // Unknown hosts never choose the callback.
    assert.strictEqual(redirectUriForRequest(configured, { headers: { host: 'attacker.example' } }, env), configured);
    assert.strictEqual(redirectUriForRequest(configured, { headers: { host: 'api.getrevluma.com.attacker.example' } }, env), configured);
    assert.strictEqual(redirectUriForRequest(configured, { headers: {} }, env), configured);
    assert.strictEqual(redirectUriForRequest(configured, null, env), configured);
  }
  assert.deepStrictEqual([...callbackHosts('https://api.getrevluma.com/api/v1/shopify/callback', env)].sort(),
    ['api.getrevluma.com', 'revluma-backend-lqve.onrender.com']);
  // Local development keeps its configured http callback.
  assert.strictEqual(redirectUriForRequest('http://localhost:8000/api/v1/shopify/callback', { headers: { host: 'localhost:8000' } }, {}),
    'http://localhost:8000/api/v1/shopify/callback');

  console.log('cookieOptions tests passed');
}

run();

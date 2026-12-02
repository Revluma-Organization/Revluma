/**
 * Lightweight unit checks for logout controller invariants.
 * Run with: node --test Backend/src/controller/__tests__/logout.logic.test.js
 * (or: node Backend/src/controller/__tests__/logout.logic.test.js)
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const controllerPath = path.join(__dirname, '..', 'authController.js');
const source = fs.readFileSync(controllerPath, 'utf8');

// Count exports.logout assignments — duplicate definitions silently overwrite.
const logoutExports = source.match(/exports\.logout\s*=/g) || [];
assert.strictEqual(
  logoutExports.length,
  1,
  `Expected exactly one exports.logout definition, found ${logoutExports.length}`,
);

assert.ok(
  /function clearRefreshCookies[\s\S]*?clearCookie\('refresh_token'/.test(source) &&
    /exports\.logout[\s\S]*?clearRefreshCookies\(req, res\)/.test(source),
  'logout must clear the refresh_token cookie (scoped and legacy paths)',
);

assert.ok(
  source.includes('readRefreshTokenFromRequest'),
  'logout must read the refresh token from the HttpOnly cookie',
);

assert.ok(
  source.includes('setRefreshCookie(req, res, session.refreshToken'),
  'login must set the cookie from the session refresh token (not an undefined variable)',
);

assert.ok(
  !/res\.cookie\(\s*"refresh_token"\s*,\s*refreshToken\s*,/.test(source),
  'login must not set cookie with undefined variable refreshToken',
);

console.log('logout.logic.test.js: all assertions passed');

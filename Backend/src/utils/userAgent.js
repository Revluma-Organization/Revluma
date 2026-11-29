/**
 * Turns a raw User-Agent header into the plain device facts shown on
 * Settings > Active sessions and in sign-in alert emails
 * ("Chrome 157 on Windows", desktop).
 *
 * Deliberately conservative: browsers freeze parts of the UA string
 * (Windows 11 still reports "Windows NT 10.0", every Mac reports 10.15.7), so
 * only the OS family is shown, never a frozen OS version, and only the
 * browser's major version.
 */

const Bowser = require('bowser');

const MAX_UA_LENGTH = 512;
const DEVICE_TYPES = new Set(['desktop', 'mobile', 'tablet']);

function clean(value, max = 64) {
  if (typeof value !== 'string') return null;
  // Strip control characters so a crafted header can never break an email or a log line.
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text ? text.slice(0, max) : null;
}

function majorVersion(version) {
  const match = typeof version === 'string' ? version.match(/^\d+/) : null;
  return match ? match[0] : null;
}

function parseUserAgent(rawUserAgent) {
  const userAgent = clean(String(rawUserAgent || ''), MAX_UA_LENGTH);
  if (!userAgent) {
    return { userAgent: null, browser: null, browserVersion: null, os: null, osVersion: null, deviceType: 'unknown' };
  }

  let parsed = {};
  try {
    parsed = Bowser.parse(userAgent);
  } catch {
    parsed = {};
  }

  const browser = clean(parsed.browser?.name);
  const os = clean(parsed.os?.name);
  const platformType = parsed.platform?.type;
  const deviceType = DEVICE_TYPES.has(platformType) ? platformType : (os ? 'desktop' : 'unknown');
  // Mobile OS versions are real (iOS 18, Android 14); desktop ones are frozen.
  const osVersion = ['iOS', 'Android', 'iPadOS'].includes(os) ? majorVersion(parsed.os?.version) : null;

  return {
    userAgent,
    browser,
    browserVersion: majorVersion(parsed.browser?.version),
    os,
    osVersion,
    deviceType,
  };
}

/** "Chrome on Windows", "Safari on iOS", or a safe fallback. */
function deviceLabel({ browser, os } = {}) {
  if (browser && os) return `${browser} on ${os}`;
  if (browser) return browser;
  if (os) return os;
  return 'Unknown device';
}

module.exports = { parseUserAgent, deviceLabel };

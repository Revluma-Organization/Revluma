'use strict';

// Which Shopify scopes the pixel needs, and whether reconnecting could ever
// produce them.
//
// Pure by design: the answer depends only on a store's recorded grant, so it can
// be reasoned about and tested without a database or a Shopify call. It lives
// here rather than inside pixelConnectionService because that module pulls the
// Prisma client transitively, which made this logic untestable outside CI.

/**
 * Scopes the pixel needs.
 *
 * `write_pixels` lets Revluma add its own analytics pixel. `read_customer_events`
 * lets it read the consent signals that decide whether an event may be recorded.
 */
const REQUIRED_SCOPES = Object.freeze(['write_pixels', 'read_customer_events']);

/**
 * Scopes every OAuth request includes via `buildInstallUrl`'s baseline,
 * whatever SHOPIFY_SCOPES says. `write_pixels` is only requested when the
 * environment asks for it, so it is deliberately not in this list: a missing
 * `write_pixels` alone does not prove the app version is at fault, but a missing
 * baseline scope does.
 */
const REQUESTED_ON_EVERY_INSTALL = Object.freeze(['read_customer_events']);

/** The access reasons a store can report. */
const ACCESS_REASON = Object.freeze({
  APP_VERSION_MISSING_SCOPE: 'app_version_missing_scope',
  CONSENT_WITHHELD: 'consent_withheld',
});

function grantedScopes(store) {
  return new Set(
    String(store?.granted_scopes || '')
      .split(',')
      .map((scope) => scope.trim())
      .filter(Boolean),
  );
}

/**
 * Required scopes the grant does not satisfy.
 *
 * A write scope satisfies the matching read requirement, because Shopify
 * consolidates some read scopes into their write counterpart and the pixel only
 * needs to *read* consent signals.
 */
function missingScopes(store) {
  const granted = grantedScopes(store);
  return REQUIRED_SCOPES.filter(
    (scope) => !granted.has(scope) && !(scope.startsWith('read_') && granted.has(`write_${scope.slice(5)}`)),
  );
}

/**
 * Why the pixel cannot be installed, and whether reconnecting could ever help.
 *
 * Shopify grants the intersection of the scopes an app *version* declares and
 * the scopes the OAuth request asks for. A version that never declared
 * `write_pixels` caps every install on that version, no matter how many times
 * the merchant reconnects — the authorize screen cannot offer a permission the
 * app does not declare.
 *
 * This distinction was missing, and it cost real time: the card told the
 * merchant "Reconnect Shopify to approve pixel access" for a store whose app
 * version made that action impossible. Reconnecting re-requested a scope that
 * could never arrive, and the store came back at the same 25 read-only scopes.
 * The remedy is an operator changing the app version, so the UI must say that
 * rather than send the merchant round the same loop again.
 */
function pixelAccess(store) {
  const missing = missingScopes(store);

  // Two independent questions, which one flag used to conflate:
  //
  //   can_install      - does the store hold every scope the pixel needs right
  //                      now? This gates the "Turn on" button.
  //   reconnect_helps  - if not, would reconnecting ever change that? This
  //                      decides whether to offer the button at all.
  //
  // A store missing only `write_pixels` can be fixed by reconnecting (false
  // can_install, true reconnect_helps). A store on an app version that never
  // declared the scope cannot (false, false) and must not be offered a button.
  if (missing.length === 0) {
    return { can_install: true, reconnect_helps: false, missing_scopes: [] };
  }

  // If a scope that every request asks for is missing, the ceiling is the app
  // version, not the merchant's consent.
  const versionCapped = missing.some((scope) => REQUESTED_ON_EVERY_INSTALL.includes(scope));
  return {
    can_install: false,
    reconnect_helps: !versionCapped,
    missing_scopes: missing,
    reason: versionCapped ? ACCESS_REASON.APP_VERSION_MISSING_SCOPE : ACCESS_REASON.CONSENT_WITHHELD,
  };
}

module.exports = {
  REQUIRED_SCOPES,
  REQUESTED_ON_EVERY_INSTALL,
  ACCESS_REASON,
  grantedScopes,
  missingScopes,
  pixelAccess,
};

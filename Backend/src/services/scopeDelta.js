'use strict';

// Why a store is missing a capability, and who can restore it.
//
// Revluma has more than one way to lose access, and they looked identical from
// the outside: a GraphQL query returns ACCESS_DENIED and the reader logs a
// failure. The operator then had no way to tell apart
//
//   * the app version never declared the scope - only an operator can fix it,
//     by editing the app version and re-releasing;
//   * the store was installed before the app declared it - the merchant has to
//     reconnect (or an operator can force a reauth);
//   * the app declares it and the merchant withheld consent - the merchant has
//     to reconnect;
//   * the scope is granted but the query still fails - the scope is not the
//     problem, and telling anyone to reconnect would waste their time.
//
// This module answers that question for every resource the product can read. It
// is pure: the caller supplies the store's recorded grant and the scopes the app
// version declares. Keeping it free of Prisma and Shopify calls means the
// classification is testable and cannot itself fail against a live store.
//
// The distinction is not academic. The test store sits on an app version that
// declared 25 scopes and never declared `write_pixels`; every reconnect returned
// the identical 25. The merchant was shown "Reconnect Shopify to approve pixel
// access" and did exactly that, repeatedly, for no result. Nothing changes until
// the app version declares the scope, so the product must say so plainly rather
// than ask for an action that cannot succeed.

const { definitions } = require('./authorizedResourceCatalog');
const { REQUIRED_SCOPES: PIXEL_SCOPES } = require('./pixelAccess');

/** Who has to act. */
const ACTOR = Object.freeze({
  OPERATOR: 'operator', // change the app version, then re-release
  MERCHANT: 'merchant', // reconnect/approve at the Shopify authorize screen
  NONE: 'none', // nothing is wrong
  INVESTIGATE: 'investigate', // granted but failing - not a scope problem
});

/** What the capability's state means. */
const STATE = Object.freeze({
  AVAILABLE: 'available', // every required scope is granted
  RECOVERABLE: 'recoverable', // declares them, grant lacks them - reconnect fixes
  VERSION_CAPPED: 'version_capped', // this app version never declared them
  UNDECLARED: 'undeclared', // declared set unknown - cannot say who is at fault
});

/**
 * Scopes declared by a specific app version.
 *
 * Operators read these off the Dev Dashboard for the version the store is
 * actually pinned to, then record them. `null` means "not recorded", which is
 * different from "recorded as empty" and must never be reported as a fault.
 */
function declaredScopeSet(declaredScopes) {
  if (declaredScopes == null) return null;
  const list = Array.isArray(declaredScopes) ? declaredScopes : String(declaredScopes).split(',');
  return new Set(list.map((scope) => String(scope).trim()).filter(Boolean));
}

function grantedScopeSet(grantedScopes) {
  const list = Array.isArray(grantedScopes) ? grantedScopes : String(grantedScopes || '').split(',');
  return new Set(list.map((scope) => String(scope).trim()).filter(Boolean));
}

/** A write scope satisfies the matching read requirement, as Shopify grants it. */
function satisfies(granted, scope) {
  return granted.has(scope) || (scope.startsWith('read_') && granted.has(`write_${scope.slice(5)}`));
}

/**
 * Classify one resource.
 *
 * `declared` may be null. When it is, a missing scope is reported as
 * `undeclared` and the actor is `investigate`: the honest answer is that nobody
 * knows yet, and guessing "reconnect" is how the loop started.
 */
function classifyResource({ id, requiredScopes, granted, declared }) {
  const missingFromGrant = requiredScopes.filter((scope) => !satisfies(granted, scope));
  if (missingFromGrant.length === 0) {
    return { id, state: STATE.AVAILABLE, missing_scopes: [], actor: ACTOR.NONE, reconnect_helps: false };
  }

  if (!declared) {
    return { id, state: STATE.UNDECLARED, missing_scopes: missingFromGrant, actor: ACTOR.INVESTIGATE, reconnect_helps: false };
  }

  const undeclared = missingFromGrant.filter((scope) => !satisfies(declared, scope));
  if (undeclared.length > 0) {
    // The version cannot grant it. Reconnecting re-requests a permission the
    // app does not have, and Shopify returns the same grant every time.
    return { id, state: STATE.VERSION_CAPPED, missing_scopes: missingFromGrant, undeclared_scopes: undeclared, actor: ACTOR.OPERATOR, reconnect_helps: false };
  }

  return { id, state: STATE.RECOVERABLE, missing_scopes: missingFromGrant, actor: ACTOR.MERCHANT, reconnect_helps: true };
}

/**
 * Scope delta for every resource the product can read.
 *
 * `resources` defaults to the authorized resource catalog, so the answer always
 * tracks what the code can actually do. Callers may pass a narrower list (the
 * pixel, for instance) when they care about one capability.
 */
// The pixel is a product capability but not a GraphQL resource, so it is absent
// from the authorized resource catalog. Without it here the diagnostic would
// miss the one capability that has been blocked the longest, and would report a
// store as fully available while its pixel was still un-installable.
const PIXEL_RESOURCE = Object.freeze({ id: 'storefront.pixel', requiredScopes: PIXEL_SCOPES });

function defaultResources() {
  return [
    ...Object.entries(definitions).map(([id, def]) => ({ id, requiredScopes: def.scopes })),
    PIXEL_RESOURCE,
  ];
}

function scopeDelta({ grantedScopes, declaredScopes, resources = null } = {}) {
  const granted = grantedScopeSet(grantedScopes);
  const declared = declaredScopeSet(declaredScopes);

  const targets = resources || defaultResources();

  const rows = targets.map(({ id, requiredScopes }) => classifyResource({
    id,
    requiredScopes: [...new Set(requiredScopes)],
    granted,
    declared,
  }));

  // A scope can be required by several resources; report it once, with the
  // smallest common diagnosis. Version-capped wins, because it is the fact the
  // operator most needs to see and the one no reconnect can change.
  const byScope = new Map();
  for (const row of rows) {
    for (const scope of row.missing_scopes) {
      const current = byScope.get(scope);
      const next = {
        scope,
        state: row.state,
        actor: row.actor,
        reconnect_helps: row.reconnect_helps,
        needed_by: [...new Set([...(current?.needed_by || []), row.id])],
      };
      if (!current || (current.state !== STATE.VERSION_CAPPED && row.state === STATE.VERSION_CAPPED)) {
        byScope.set(scope, next);
      } else {
        byScope.set(scope, { ...current, needed_by: next.needed_by });
      }
    }
  }

  const affected = rows.filter((row) => row.state !== STATE.AVAILABLE);
  const scopes = [...byScope.values()].sort((a, b) => a.scope.localeCompare(b.scope));

  return {
    // The single line an operator can act on.
    verdict: summarize(rows, scopes, declared),
    declared_scopes_recorded: declared ? declared.size : null,
    granted_scopes_recorded: granted.size,
    resources_total: rows.length,
    resources_available: rows.length - affected.length,
    version_capped: affected.filter((row) => row.state === STATE.VERSION_CAPPED),
    recoverable: affected.filter((row) => row.state === STATE.RECOVERABLE),
    undeclared: affected.filter((row) => row.state === STATE.UNDECLARED),
    missing_scopes: scopes,
    needs_operator: scopes.filter((item) => item.actor === ACTOR.OPERATOR).map((item) => item.scope),
    needs_merchant: scopes.filter((item) => item.actor === ACTOR.MERCHANT).map((item) => item.scope),
  };
}

function summarize(rows, scopes, declared) {
  const capped = scopes.filter((item) => item.state === STATE.VERSION_CAPPED);
  if (capped.length > 0) {
    return `${capped.length} scope(s) are not declared by the app version this store runs, so no reconnect can grant them. Update the app version to declare ${capped.map((item) => item.scope).join(', ')}, release it, then reconnect the store.`;
  }
  if (!declared) {
    const unknown = scopes.filter((item) => item.state === STATE.UNDECLARED);
    if (unknown.length > 0) {
      return `The grant is missing ${unknown.length} scope(s) and the app version's declared scopes are not recorded, so the cause is unknown. Record the declared scopes for the version this store runs before asking anyone to act.`;
    }
  }
  const recoverable = scopes.filter((item) => item.state === STATE.RECOVERABLE);
  if (recoverable.length > 0) {
    return `${recoverable.length} scope(s) are declared by the app version but not granted to this store. Reconnecting will grant them.`;
  }
  return 'Every scope the product can use is granted to this store.';
}

module.exports = { ACTOR, STATE, PIXEL_RESOURCE, scopeDelta, classifyResource, declaredScopeSet, grantedScopeSet };

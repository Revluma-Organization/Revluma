'use strict';

const { evaluateTransition, safeReason } = require('./integrationLifecycle');

function defaultDb() { return require('../configs/database').prisma; }

async function recordIntegrationEvent({ storeId, type, reasonCode, observedAt = new Date(), source = 'backend', eventReference, capability = 'shopify' }, db = defaultDb()) {
  return db.$transaction(async (tx) => {
    const store = await tx.stores.findUnique({ where: { id: storeId } });
    if (!store) return { accepted: false, reason: 'store_not_found' };
    if (eventReference) {
      const duplicate = await tx.integration_lifecycle_events.findUnique({
        where: { store_id_source_event_reference: { store_id: storeId, source, event_reference: eventReference } },
        select: { id: true },
      });
      if (duplicate) return { accepted: false, reason: 'duplicate_event', eventId: duplicate.id };
    }
    const transition = evaluateTransition(store, { type, reasonCode, observedAt });
    if (!transition.accepted) return transition;
    const now = new Date();
    const updated = await tx.stores.updateMany({
      where: { id: storeId, integration_version: store.integration_version },
      data: {
        integration_state: transition.state,
        integration_reason_code: transition.reasonCode,
        integration_changed_at: transition.observedAt,
        integration_version: { increment: 1 },
        updated_at: now,
        ...(transition.clearAuthorization ? { status: 'disconnected', access_token: null, access_token_expires_at: null, refresh_token: null, refresh_token_expires_at: null, granted_scopes: null } : {}),
        ...(type === 'authorization_verified' ? { status: 'active', authorization_verified_at: transition.observedAt, sync_error_code: null, sync_consecutive_failures: 0, sync_next_attempt_at: null, sync_last_failure_class: null } : {}),
        ...(type === 'reconnect_started' ? { status: store.status === 'disconnected' ? 'disconnected' : store.status } : {}),
      },
    });
    if (updated.count !== 1) return { accepted: false, reason: 'concurrent_state_change' };
    if (transition.clearAuthorization && typeof tx.store_pixel_connections?.updateMany === 'function') {
      await tx.store_pixel_connections.updateMany({
        where: { store_id: storeId },
        data: { status: 'not_installed', web_pixel_id: null, last_error: null, updated_at: now },
      });
    }
    if (
      type === 'authorization_verified'
      && typeof tx.store_sync_domain_states?.findMany === 'function'
      && typeof tx.store_sync_domain_states?.updateMany === 'function'
    ) {
      const failedDomains = await tx.store_sync_domain_states.findMany({
        where: { store_id: storeId, status: { in: ['failed', 'degraded'] } },
        select: { domain: true, failure_class: true, error_code: true },
      });
      const staleAuthDomains = (failedDomains || [])
        .filter((row) => row && (
          row.failure_class === 'auth'
          || /ACCESS_DENIED|PERMISSION|SCOPE|403|FORBIDDEN|TOKEN_(EXPIRED|INVALID)|EXPIRED|401|UNAUTHORIZED|OAUTH|AUTHORIZATION/i.test(String(row.error_code || ''))
        ))
        .map((row) => row.domain)
        .filter(Boolean);
      if (staleAuthDomains.length > 0) {
        await tx.store_sync_domain_states.updateMany({
          where: { store_id: storeId, domain: { in: staleAuthDomains }, status: { in: ['failed', 'degraded'] } },
          data: {
            status: 'never_run',
            canonical_status: 'never_run',
            coverage_state: 'unknown',
            failure_class: 'none',
            capability_state: 'unknown',
            retry_eligible: false,
            error_code: null,
            error_details: null,
            error_since: null,
            retry_count: 0,
            updated_at: now,
          },
        });
      }
    }
    const event = await tx.integration_lifecycle_events.create({
      data: {
        store_id: storeId,
        event_type: type,
        from_state: store.integration_state,
        to_state: transition.state,
        reason_code: safeReason(transition.reasonCode),
        source,
        event_reference: eventReference || null,
        observed_at: transition.observedAt,
        capability,
        metadata: {},
      },
    });
    return { accepted: true, state: transition.state, reasonCode: transition.reasonCode, eventId: event.id };
  });
}

module.exports = { recordIntegrationEvent };

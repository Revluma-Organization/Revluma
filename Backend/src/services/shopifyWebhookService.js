const { prisma } = require('../configs/database');
const { shopifyGraphql } = require('./shopifyGraphql');
const logger = require('../utils/logger');
const { REQUIRED_SUBSCRIPTIONS, OPTIONAL_WATCHDOG_SUBSCRIPTIONS } = require('./shopifyWebhookTopics');
const { beginAttempt, recordSuccess, recordFailure } = require('./syncDomainState');

async function listSubscriptions(store) {
  const query = `
    query WebhookSubscriptions {
      webhookSubscriptions(first: 250) {
        nodes { id topic uri }
      }
    }
  `;
  try {
    const data = await shopifyGraphql(store, query);
    const nodes = data.webhookSubscriptions?.nodes;
    if (!Array.isArray(nodes) || nodes.some(item => typeof item?.id !== 'string' || typeof item?.topic !== 'string' || typeof item?.uri !== 'string')) {
      throw Object.assign(new Error('Shopify webhook subscription response was invalid'), { code: 'SHOPIFY_WEBHOOK_LIST_MALFORMED' });
    }
    return nodes;
  } catch (error) {
    // Listing subscriptions is a prerequisite for reconciliation. Preserve the original
    // provider/network failure so the caller's final sync log records the actionable cause.
    const safeErrors = safeShopifyErrors(error);
    logger.error('shopify_webhook_subscription_list_failed', {
      store_id: store.id,
      stage: 'list_existing_subscriptions',
      error_code: error.code || error.name || 'webhook_subscription_list_error',
      http_status: error.status || error.response?.status || null,
      network_code: error.networkCode || null,
      shopify_errors: safeErrors,
    });
    error.setupStage = 'list_existing_subscriptions';
    throw error;
  }
}

async function createSubscription(store, topic, uri) {
  const mutation = `
    mutation CreateWebhook($topic: WebhookSubscriptionTopic!, $subscription: WebhookSubscriptionInput!) {
      webhookSubscriptionCreate(topic: $topic, webhookSubscription: $subscription) {
        webhookSubscription { id topic uri }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyGraphql(store, mutation, {
    topic,
    subscription: { uri, format: 'JSON' },
  });
  const result = data.webhookSubscriptionCreate;
  if (result?.userErrors?.length || !result?.webhookSubscription) {
    const error = new Error('shopify_webhook_subscription_failed');
    error.code = 'SHOPIFY_WEBHOOK_USER_ERROR';
    error.shopifyErrors = (result?.userErrors || []).slice(0, 5).map((item) => ({
      field: Array.isArray(item.field) ? item.field.slice(0, 8) : [],
      message: String(item.message || 'Unknown webhook user error').slice(0, 300),
    }));
    throw error;
  }
  return result.webhookSubscription;
}

async function updateSubscription(store, id, uri) {
  const mutation = `
    mutation UpdateWebhook($id: ID!, $subscription: WebhookSubscriptionInput!) {
      webhookSubscriptionUpdate(id: $id, webhookSubscription: $subscription) {
        webhookSubscription { id topic uri }
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyGraphql(store, mutation, {
    id,
    subscription: { uri, format: 'JSON' },
  });
  const result = data.webhookSubscriptionUpdate;
  if (result?.userErrors?.length || !result?.webhookSubscription) {
    const error = new Error('shopify_webhook_subscription_update_failed');
    error.code = 'SHOPIFY_WEBHOOK_USER_ERROR';
    error.shopifyErrors = (result?.userErrors || []).slice(0, 5).map((item) => ({
      field: Array.isArray(item.field) ? item.field.slice(0, 8) : [],
      message: String(item.message || 'Unknown webhook update user error').slice(0, 300),
    }));
    throw error;
  }
  return result.webhookSubscription;
}

async function deleteSubscription(store, id) {
  const mutation = `
    mutation DeleteWebhook($id: ID!) {
      webhookSubscriptionDelete(id: $id) {
        deletedWebhookSubscriptionId
        userErrors { field message }
      }
    }
  `;
  const data = await shopifyGraphql(store, mutation, { id });
  const result = data.webhookSubscriptionDelete;
  if (result?.userErrors?.length) {
    const error = new Error('shopify_webhook_subscription_delete_failed');
    error.code = 'SHOPIFY_WEBHOOK_USER_ERROR';
    error.shopifyErrors = (result.userErrors || []).slice(0, 5).map((item) => ({
      field: Array.isArray(item.field) ? item.field.slice(0, 8) : [],
      message: String(item.message || 'Unknown webhook delete user error').slice(0, 300),
    }));
    throw error;
  }
  return result?.deletedWebhookSubscriptionId || id;
}

function safeShopifyErrors(error) {
  return (error.shopifyErrors || []).slice(0, 5).map((item) => ({
    field: Array.isArray(item.field) ? item.field.slice(0, 8) : [],
    message: String(item.message || 'Webhook registration failed').slice(0, 300),
  }));
}

async function persistTopicFailure({ store, topic, uri, failureRecordId, safeMessage, errorCode }) {
  // Persistence failures must not abort attempts for other independent webhook topics.
  const operations = [
    () => prisma.webhook_registrations.update({
      where: { store_id_external_id: { store_id: store.id, external_id: `setup-state:${topic}` } },
      data: { status: 'failed', last_error: safeMessage.slice(0, 2000), last_error_code: String(errorCode || 'WEBHOOK_REGISTRATION_FAILED').slice(0, 120), remediation_required: true, last_registration_attempt_at: new Date(), completed_at: new Date(), updated_at: new Date() },
    }),
    () => prisma.webhook_registrations.upsert({
      where: { store_id_external_id: { store_id: store.id, external_id: failureRecordId } },
      create: {
        store_id: store.id,
        external_id: failureRecordId,
        topic,
        delivery_url: uri,
        status: 'failed',
        last_error: safeMessage.slice(0, 2000),
        last_error_code: String(errorCode || 'WEBHOOK_REGISTRATION_FAILED').slice(0, 120),
        remediation_required: true,
        last_registration_attempt_at: new Date(),
        completed_at: new Date(),
      },
      update: { topic, delivery_url: uri, status: 'failed', last_error: safeMessage.slice(0, 2000), last_error_code: String(errorCode || 'WEBHOOK_REGISTRATION_FAILED').slice(0, 120), remediation_required: true, last_registration_attempt_at: new Date(), completed_at: new Date(), updated_at: new Date() },
    }),
  ];

  for (const persist of operations) {
    try {
      await persist();
    } catch (persistenceError) {
      logger.error('shopify_webhook_setup_state_persistence_failed', {
        store_id: store.id,
        topic,
        error_code: persistenceError.code || persistenceError.name || 'database_error',
      });
    }
  }
}

async function reconcileShopifyWebhooks(store) {
  const baseUrl = String(process.env.BACKEND_URL || '').replace(/\/$/, '');
  if (!/^https:\/\//i.test(baseUrl)) throw new Error('backend_public_url_required');
  const trackDomainState = Boolean(prisma && prisma.store_sync_domain_states && typeof prisma.store_sync_domain_states.upsert === 'function');
  if (trackDomainState) {
    await beginAttempt(store.id, 'webhooks', prisma);
  }
  // Listing is a global prerequisite: if Shopify cannot return its subscriptions, no topic
  // can be safely reconciled. Let the caller surface this as a setup-level failure.
  let existing;
  try {
    existing = await listSubscriptions(store);
  } catch (error) {
    if (trackDomainState) {
      await recordFailure(store.id, 'webhooks', error, {}, prisma);
    }
    throw error;
  }
  let created = 0;
  let updated = 0;
  const failures = [];

  for (const [topic, path] of REQUIRED_SUBSCRIPTIONS) {
    const uri = `${baseUrl}/api/v1/webhooks/shopify/${path}`;
    const failureRecordId = `setup-failure:${topic}`;
    try {
      // Setup-state persistence is best-effort at the start of a topic attempt. A transient
      // database write failure must not prevent us from asking Shopify to register the topic.
      try {
        await prisma.webhook_registrations.upsert({
          where: { store_id_external_id: { store_id: store.id, external_id: `setup-state:${topic}` } },
          create: { store_id: store.id, external_id: `setup-state:${topic}`, topic, delivery_url: uri, status: 'running', attempt_count: 1, started_at: new Date(), last_registration_attempt_at: new Date(), last_error: null, last_error_code: null, remediation_required: false, required: true },
          update: { topic, delivery_url: uri, status: 'running', attempt_count: { increment: 1 }, started_at: new Date(), last_registration_attempt_at: new Date(), completed_at: null, last_error: null, last_error_code: null, remediation_required: false, required: true, updated_at: new Date() },
        });
      } catch (persistenceError) {
        logger.error('shopify_webhook_setup_state_persistence_failed', {
          store_id: store.id,
          topic,
          error_code: persistenceError.code || persistenceError.name || 'database_error',
        });
      }

      let subscription = existing.find((item) => item.topic === topic && item.uri === uri);
      let migratedLegacy = false;
      if (!subscription) {
        // A subscription for this topic may already exist at an older callback
        // URL (for example, a retired Render service hostname). Migrate it in
        // place via webhookSubscriptionUpdate instead of leaving a dead endpoint
        // active or creating a duplicate subscription.
        const topicMatch = existing.find((item) => item.topic === topic);
        if (topicMatch) {
          subscription = await updateSubscription(store, topicMatch.id, uri);
          migratedLegacy = true;
          updated += 1;
          logger.info('shopify_webhook_legacy_subscription_migrated', {
            store_id: store.id,
            topic,
            subscription_id: topicMatch.id,
            from_uri: topicMatch.uri,
            to_uri: subscription.uri || uri,
          });
        } else {
          subscription = await createSubscription(store, topic, uri);
          created += 1;
        }
      }
      const effectiveUri = subscription.uri || uri;

      // Best-effort cleanup of stale duplicate Shopify subscriptions for the
      // same topic (only after the canonical subscription is confirmed).
      const duplicates = existing.filter((item) => item.topic === topic && item.id !== subscription.id);
      for (const dup of duplicates) {
        try {
          await deleteSubscription(store, dup.id);
          if (typeof prisma.webhook_registrations.deleteMany === 'function') {
            await prisma.webhook_registrations.deleteMany({
              where: { store_id: store.id, external_id: dup.id },
            });
          }
          logger.info('shopify_webhook_duplicate_cleaned', {
            store_id: store.id,
            topic,
            deleted_subscription_id: dup.id,
            stale_uri: dup.uri,
          });
        } catch (cleanupError) {
          logger.warn('shopify_webhook_duplicate_cleanup_failed', {
            store_id: store.id,
            topic,
            subscription_id: dup.id,
            error_code: cleanupError.code || cleanupError.name || 'webhook_cleanup_error',
          });
        }
      }

      await prisma.webhook_registrations.upsert({
        where: { store_id_external_id: { store_id: store.id, external_id: subscription.id } },
        create: {
          store_id: store.id,
          external_id: subscription.id,
          topic,
          delivery_url: effectiveUri,
          status: 'active',
          last_error: null,
          last_error_code: null,
          remediation_required: false,
          required: true,
          last_verified_at: new Date(),
          last_registration_attempt_at: new Date(),
          completed_at: new Date(),
        },
        update: { topic, delivery_url: effectiveUri, status: 'active', last_error: null, last_error_code: null, remediation_required: false, required: true, last_verified_at: new Date(), last_registration_attempt_at: new Date(), completed_at: new Date(), updated_at: new Date() },
      });
      await prisma.webhook_registrations.deleteMany({
        where: { store_id: store.id, external_id: failureRecordId },
      });
      // Prune any superseded DB subscription rows for this topic so historical
      // retired URLs do not linger in webhook_registrations.
      if (typeof prisma.webhook_registrations.findMany === 'function' && typeof prisma.webhook_registrations.deleteMany === 'function') {
        try {
          const topicRows = await prisma.webhook_registrations.findMany({
            where: { store_id: store.id, topic },
            select: { external_id: true },
          });
          for (const row of topicRows || []) {
            if (row?.external_id && row.external_id !== subscription.id && !String(row.external_id).startsWith('setup-')) {
              await prisma.webhook_registrations.deleteMany({
                where: { store_id: store.id, external_id: row.external_id },
              });
            }
          }
        } catch {
          // Best-effort DB hygiene; never fail topic reconciliation.
        }
      }
      await prisma.webhook_registrations.update({
        where: { store_id_external_id: { store_id: store.id, external_id: `setup-state:${topic}` } },
        data: { status: 'succeeded', last_error: null, last_error_code: null, remediation_required: false, last_verified_at: new Date(), last_registration_attempt_at: new Date(), completed_at: new Date(), updated_at: new Date() },
      });
      logger.info('shopify_webhook_topic_setup', { store_id: store.id, topic, outcome: migratedLegacy ? 'migrated_legacy_subscription' : (created ? 'registered_or_confirmed' : 'registered') });
    } catch (error) {
      const safeErrors = safeShopifyErrors(error);
      const code = error.code || error.name || 'webhook_setup_error';
      failures.push({ topic, code, errors: safeErrors });
      const providerMessage = safeErrors.map((item) => item.message).filter(Boolean).join('; ');
      const safeMessage = (providerMessage || (error.code === 'SHOPIFY_WEBHOOK_USER_ERROR'
        ? 'Shopify rejected the webhook subscription.'
        : 'Webhook registration failed. Check server diagnostics.')).slice(0, 2000);

      await persistTopicFailure({ store, topic, uri, failureRecordId, safeMessage, errorCode: code });
      logger.error('shopify_webhook_topic_setup', {
        store_id: store.id,
        topic,
        outcome: 'failed',
        error_code: code,
        http_status: error.status || null,
        network_code: error.networkCode || null,
        shopify_errors: safeErrors,
      });
      // Deliberately continue: one topic failure must not skip the remaining topics.
    }
  }

  if (failures.length) {
    const error = new Error('shopify_webhook_reconciliation_incomplete');
    error.code = 'SHOPIFY_WEBHOOK_RECONCILIATION_INCOMPLETE';
    error.webhookFailures = failures;
    if (trackDomainState) {
      await recordFailure(store.id, 'webhooks', error, {
        discovered: REQUIRED_SUBSCRIPTIONS.length,
        inserted: created,
      }, prisma);
    }
    throw error;
  }
  if (trackDomainState) {
    await recordSuccess(store.id, 'webhooks', {
      discovered: REQUIRED_SUBSCRIPTIONS.length,
      inserted: created,
      updated: Math.max(0, REQUIRED_SUBSCRIPTIONS.length - created),
      pagesCompleted: 1,
      paginationComplete: true,
    }, prisma);
  }

  // Best-effort reconciliation of optional real-time Watchdog webhooks (e.g. THEMES_PUBLISH)
  // when the store explicitly holds the required scope. Never blocks or fails core webhook sync.
  const grantedSet = new Set(String(store?.granted_scopes || '').split(',').map((s) => s.trim()).filter(Boolean));
  for (const [topic, path, requiredScope] of OPTIONAL_WATCHDOG_SUBSCRIPTIONS || []) {
    if (requiredScope && !grantedSet.has(requiredScope) && !grantedSet.has(`write_${requiredScope.slice(5)}`)) continue;
    const uri = `${baseUrl}/api/v1/webhooks/shopify/${path}`;
    try {
      let subscription = existing.find((item) => item.topic === topic && item.uri === uri);
      if (!subscription) {
        const legacy = existing.find((item) => item.topic === topic);
        subscription = legacy
          ? await updateSubscription(store, legacy.id, uri)
          : await createSubscription(store, topic, uri);
      }
      await prisma.webhook_registrations.upsert({
        where: { store_id_external_id: { store_id: store.id, external_id: subscription.id } },
        create: {
          store_id: store.id,
          external_id: subscription.id,
          topic,
          delivery_url: subscription.uri || uri,
          status: 'active',
          required: false,
          last_verified_at: new Date(),
          last_registration_attempt_at: new Date(),
          completed_at: new Date(),
        },
        update: {
          topic,
          delivery_url: subscription.uri || uri,
          status: 'active',
          required: false,
          last_verified_at: new Date(),
          last_registration_attempt_at: new Date(),
          completed_at: new Date(),
          updated_at: new Date(),
        },
      });
    } catch (optErr) {
      logger.warn('shopify_optional_watchdog_webhook_skipped', {
        store_id: store.id,
        topic,
        error_code: optErr?.code || optErr?.name || 'optional_webhook_error',
      });
    }
  }

  return { required: REQUIRED_SUBSCRIPTIONS.length, created, updated, failures: [] };
}

module.exports = { REQUIRED_SUBSCRIPTIONS, OPTIONAL_WATCHDOG_SUBSCRIPTIONS, reconcileShopifyWebhooks };

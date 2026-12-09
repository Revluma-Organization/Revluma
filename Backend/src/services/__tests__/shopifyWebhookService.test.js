const assert = require('assert');

process.env.BACKEND_URL ||= 'https://api.example.test';

const REQUIRED = [
  ['APP_UNINSTALLED', 'app/uninstalled'],
  ['ORDERS_CREATE', 'orders/create'],
  ['ORDERS_UPDATED', 'orders/updated'],
  ['ORDERS_CANCELLED', 'orders/cancelled'],
  ['ORDERS_DELETE', 'orders/delete'],
  ['CUSTOMERS_CREATE', 'customers/create'],
  ['CUSTOMERS_UPDATE', 'customers/update'],
  ['CHECKOUTS_CREATE', 'checkouts/create'],
  ['CHECKOUTS_UPDATE', 'checkouts/update'],
  ['PRODUCTS_CREATE', 'products/create'],
  ['PRODUCTS_UPDATE', 'products/update'],
  ['PRODUCTS_DELETE', 'products/delete'],
];

function installMocks({ failTopic = null, failTopicOnce = false, failUpdateTopic = null, failPersistenceTopic = null, failList = null, existingSubscriptions = [] } = {}) {
  const attempts = [];
  const updateAttempts = [];
  const deleteAttempts = [];
  const rows = new Map();
  const logs = [];
  let topicFailureUsed = false;
  const domainRows = new Map();
  const prisma = {
    store_sync_domain_states: {
      async upsert(args) {
        const key = `${args.where.store_id_domain.store_id}:${args.where.store_id_domain.domain}`;
        const prev = domainRows.get(key) || {};
        const next = Object.keys(prev).length ? { ...prev, ...args.update } : { ...args.create };
        domainRows.set(key, next);
        return next;
      },
      async findUnique(args) {
        const key = `${args.where.store_id_domain.store_id}:${args.where.store_id_domain.domain}`;
        return domainRows.get(key) || null;
      },
    },
    webhook_registrations: {
      async findMany({ where } = {}) {
        const list = [];
        for (const [externalId, row] of rows.entries()) {
          if (!where?.topic || row.topic === where.topic) {
            list.push({ external_id: externalId, ...row });
          }
        }
        return list;
      },
      async upsert(args) {
        const externalId = args.where.store_id_external_id.external_id;
        const topic = args.create?.topic || args.update?.topic;
        if (failPersistenceTopic && topic === failPersistenceTopic && externalId === `setup-state:${topic}`) {
          const error = new Error('simulated database write failure');
          error.code = 'P2025';
          throw error;
        }
        rows.set(externalId, { ...(rows.get(externalId) || {}), ...(args.create || {}), ...(args.update || {}) });
        return rows.get(externalId);
      },
      async update(args) {
        const externalId = args.where.store_id_external_id.external_id;
        const topic = externalId.replace('setup-state:', '');
        if (failPersistenceTopic && topic === failPersistenceTopic && externalId.startsWith('setup-state:')) {
          const error = new Error('simulated database update failure');
          error.code = 'P2025';
          throw error;
        }
        rows.set(externalId, { ...(rows.get(externalId) || {}), ...args.data });
        return rows.get(externalId);
      },
      async deleteMany({ where }) {
        rows.delete(where.external_id);
        return { count: 1 };
      },
    },
  };
  const shopifyGraphql = async (_store, query, variables = {}) => {
    if (query.includes('query WebhookSubscriptions')) {
      if (failList) throw failList;
      return { webhookSubscriptions: { nodes: existingSubscriptions } };
    }
    if (query.includes('webhookSubscriptionUpdate')) {
      const existing = existingSubscriptions.find((item) => item.id === variables.id);
      updateAttempts.push({ id: variables.id, uri: variables.subscription?.uri, topic: existing?.topic });
      if (failUpdateTopic && existing?.topic === failUpdateTopic) {
        return { webhookSubscriptionUpdate: { webhookSubscription: null, userErrors: [{ field: ['subscription', 'uri'], message: 'Invalid callback URI' }] } };
      }
      return { webhookSubscriptionUpdate: { webhookSubscription: { id: variables.id, topic: existing?.topic || 'PRODUCTS_CREATE', uri: variables.subscription?.uri }, userErrors: [] } };
    }
    if (query.includes('webhookSubscriptionDelete')) {
      deleteAttempts.push(variables.id);
      return { webhookSubscriptionDelete: { deletedWebhookSubscriptionId: variables.id, userErrors: [] } };
    }
    const topic = variables.topic;
    attempts.push(topic);
    if (topic === failTopic && (!failTopicOnce || !topicFailureUsed)) {
      topicFailureUsed = true;
      return { webhookSubscriptionCreate: { webhookSubscription: null, userErrors: [{ field: ['topic'], message: 'Topic ORDERS_CREATE is not available for this app' }] } };
    }
    return { webhookSubscriptionCreate: { webhookSubscription: { id: `gid://shopify/WebhookSubscription/${topic}`, topic, uri: variables.subscription?.uri }, userErrors: [] } };
  };
  const logger = {
    info(message, fields) { logs.push({ level: 'info', message, fields }); },
    warn(message, fields) { logs.push({ level: 'warn', message, fields }); },
    error(message, fields) { logs.push({ level: 'error', message, fields }); },
  };

  for (const path of [
    require.resolve('../../configs/database'),
    require.resolve('../shopifyGraphql'),
    require.resolve('../../utils/logger'),
  ]) delete require.cache[path];
  require.cache[require.resolve('../../configs/database')] = {
    id: require.resolve('../../configs/database'), filename: require.resolve('../../configs/database'),
    loaded: true, exports: { prisma },
  };
  require.cache[require.resolve('../shopifyGraphql')] = {
    id: require.resolve('../shopifyGraphql'), filename: require.resolve('../shopifyGraphql'),
    loaded: true, exports: { shopifyGraphql },
  };
  require.cache[require.resolve('../../utils/logger')] = {
    id: require.resolve('../../utils/logger'), filename: require.resolve('../../utils/logger'),
    loaded: true, exports: logger,
  };
  delete require.cache[require.resolve('../shopifyWebhookService')];
  const service = require('../shopifyWebhookService');
  return { service, attempts, updateAttempts, deleteAttempts, rows, logs, domainRows };
}

const store = { id: 'store-test', shop_domain: 'example.myshopify.com', access_token: 'encrypted-token' };

async function verifyTopicRejectionDoesNotStopOtherTopics() {
  const { service, attempts, rows } = installMocks({ failTopic: 'ORDERS_CREATE' });
  let thrown;
  try {
    await service.reconcileShopifyWebhooks(store);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, 'reconciliation should report incomplete setup');
  assert.strictEqual(thrown.code, 'SHOPIFY_WEBHOOK_RECONCILIATION_INCOMPLETE');
  assert.deepStrictEqual(attempts, REQUIRED.map(([topic]) => topic), 'all twelve Shopify topics must be attempted in order');
  const failure = thrown.webhookFailures.find((item) => item.topic === 'ORDERS_CREATE');
  assert.ok(failure, 'ORDERS_CREATE failure should be included in the result');
  assert.match(failure.errors[0].message, /not available for this app/);
  assert.match(rows.get('setup-state:ORDERS_CREATE').last_error, /not available for this app/);
  assert.strictEqual(rows.get('setup-state:ORDERS_CREATE').status, 'failed');
}

async function verifyExactUriMatchDoesNotCreate() {
  const { service, attempts, rows } = installMocks({
    existingSubscriptions: [
      { id: 'gid://shopify/WebhookSubscription/EXACT1', topic: 'APP_UNINSTALLED', uri: 'https://api.example.test/api/v1/webhooks/shopify/app/uninstalled' },
      { id: 'gid://shopify/WebhookSubscription/EXACT2', topic: 'ORDERS_CREATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/orders/create' },
      { id: 'gid://shopify/WebhookSubscription/EXACT3', topic: 'ORDERS_UPDATED', uri: 'https://api.example.test/api/v1/webhooks/shopify/orders/updated' },
      { id: 'gid://shopify/WebhookSubscription/EXACT4', topic: 'ORDERS_CANCELLED', uri: 'https://api.example.test/api/v1/webhooks/shopify/orders/cancelled' },
      { id: 'gid://shopify/WebhookSubscription/EXACT5', topic: 'ORDERS_DELETE', uri: 'https://api.example.test/api/v1/webhooks/shopify/orders/delete' },
      { id: 'gid://shopify/WebhookSubscription/EXACT6', topic: 'CUSTOMERS_CREATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/customers/create' },
      { id: 'gid://shopify/WebhookSubscription/EXACT7', topic: 'CUSTOMERS_UPDATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/customers/update' },
      { id: 'gid://shopify/WebhookSubscription/EXACT8', topic: 'CHECKOUTS_CREATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/checkouts/create' },
      { id: 'gid://shopify/WebhookSubscription/EXACT9', topic: 'CHECKOUTS_UPDATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/checkouts/update' },
      { id: 'gid://shopify/WebhookSubscription/EXACT10', topic: 'PRODUCTS_CREATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/products/create' },
      { id: 'gid://shopify/WebhookSubscription/EXACT11', topic: 'PRODUCTS_UPDATE', uri: 'https://api.example.test/api/v1/webhooks/shopify/products/update' },
      { id: 'gid://shopify/WebhookSubscription/EXACT12', topic: 'PRODUCTS_DELETE', uri: 'https://api.example.test/api/v1/webhooks/shopify/products/delete' },
    ],
  });
  const result = await service.reconcileShopifyWebhooks(store);
  assert.deepStrictEqual(attempts, [], 'no subscription may be created when the full required set already exists at the current URI');
  assert.strictEqual(result.required, 12);
  assert.strictEqual(rows.get('gid://shopify/WebhookSubscription/EXACT1').status, 'active');
  assert.strictEqual(rows.get('gid://shopify/WebhookSubscription/EXACT1').delivery_url, 'https://api.example.test/api/v1/webhooks/shopify/app/uninstalled');
}

async function verifyLegacyUriIsMigratedInPlaceNotDuplicated() {
  const { service, attempts, updateAttempts, rows, logs } = installMocks({
    existingSubscriptions: [
      { id: 'gid://shopify/WebhookSubscription/LEGACY1', topic: 'PRODUCTS_CREATE', uri: 'https://revluma-backend-vrsd.onrender.com/api/v1/webhooks/shopify/products/create' },
    ],
  });
  const result = await service.reconcileShopifyWebhooks(store);
  assert.ok(!attempts.includes('PRODUCTS_CREATE'), 'a topic that already exists at a legacy URI must NOT be re-created');
  assert.deepStrictEqual(updateAttempts, [{
    id: 'gid://shopify/WebhookSubscription/LEGACY1',
    uri: 'https://api.example.test/api/v1/webhooks/shopify/products/create',
    topic: 'PRODUCTS_CREATE',
  }], 'legacy URI subscription must be migrated in place via webhookSubscriptionUpdate');
  assert.strictEqual(result.updated, 1);
  const migrated = rows.get('gid://shopify/WebhookSubscription/LEGACY1');
  assert.strictEqual(migrated.status, 'active');
  assert.strictEqual(migrated.delivery_url, 'https://api.example.test/api/v1/webhooks/shopify/products/create');
  assert.strictEqual(migrated.last_error, null);
  assert.strictEqual(migrated.remediation_required, false);
  assert.ok(logs.some((log) => log.message === 'shopify_webhook_legacy_subscription_migrated' && log.level === 'info'), 'legacy URI migration must be logged');
}

async function verifyDuplicateLegacySubscriptionsAreCleanedUp() {
  const { service, attempts, deleteAttempts, rows } = installMocks({
    existingSubscriptions: [
      { id: 'gid://shopify/WebhookSubscription/CURRENT1', topic: 'APP_UNINSTALLED', uri: 'https://api.example.test/api/v1/webhooks/shopify/app/uninstalled' },
      { id: 'gid://shopify/WebhookSubscription/STALE1', topic: 'APP_UNINSTALLED', uri: 'https://revluma-backend-vrsd.onrender.com/api/v1/webhooks/shopify/app/uninstalled' },
    ],
  });
  rows.set('gid://shopify/WebhookSubscription/STALE1', { topic: 'APP_UNINSTALLED', delivery_url: 'https://revluma-backend-vrsd.onrender.com/api/v1/webhooks/shopify/app/uninstalled', status: 'active' });
  await service.reconcileShopifyWebhooks(store);
  assert.ok(!attempts.includes('APP_UNINSTALLED'), 'existing exact match must not trigger create');
  assert.deepStrictEqual(deleteAttempts, ['gid://shopify/WebhookSubscription/STALE1'], 'stale duplicate subscription for the same topic must be deleted');
  assert.strictEqual(rows.has('gid://shopify/WebhookSubscription/STALE1'), false, 'superseded webhook_registrations row must be removed');
}

async function verifyLegacyMigrationRejectionSurfacesTopicFailure() {
  const { service, attempts, rows } = installMocks({
    failUpdateTopic: 'APP_UNINSTALLED',
    existingSubscriptions: [
      { id: 'gid://shopify/WebhookSubscription/LEGACY_FAIL', topic: 'APP_UNINSTALLED', uri: 'https://revluma-backend-vrsd.onrender.com/api/v1/webhooks/shopify/app/uninstalled' },
    ],
  });
  let thrown;
  try {
    await service.reconcileShopifyWebhooks(store);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown && thrown.code === 'SHOPIFY_WEBHOOK_RECONCILIATION_INCOMPLETE');
  assert.ok(thrown.webhookFailures.some((item) => item.topic === 'APP_UNINSTALLED'));
  assert.strictEqual(attempts.length, 11, 'other missing topics must still be registered');
  assert.strictEqual(rows.get('setup-state:APP_UNINSTALLED').status, 'failed');
}

async function verifyMissingTopicIsCreatedAtCurrentUri() {
  const { service, attempts, rows } = installMocks();
  await service.reconcileShopifyWebhooks(store);
  assert.deepStrictEqual(attempts, REQUIRED.map(([topic]) => topic), 'with zero remote subscriptions every topic must be created once');
  const created = rows.get('gid://shopify/WebhookSubscription/PRODUCTS_CREATE');
  assert.strictEqual(created.delivery_url, 'https://api.example.test/api/v1/webhooks/shopify/products/create');
  assert.strictEqual(created.last_error, null);
}

async function verifyInitialSubscriptionListFailureIsLoggedAndPreserved() {
  const providerError = new Error('shopify_graphql_http_request_failed');
  providerError.code = 'SHOPIFY_GRAPHQL_HTTP_ERROR';
  providerError.status = 403;
  providerError.networkCode = 'ERR_BAD_REQUEST';
  providerError.shopifyErrors = [{ message: 'Access denied for webhookSubscriptions', codes: ['ACCESS_DENIED'] }];
  const { service, attempts, logs } = installMocks({ failList: providerError });

  await assert.rejects(
    service.reconcileShopifyWebhooks(store),
    (error) => error === providerError
      && error.code === 'SHOPIFY_GRAPHQL_HTTP_ERROR'
      && error.status === 403
      && error.networkCode === 'ERR_BAD_REQUEST'
      && error.setupStage === 'list_existing_subscriptions'
  );

  assert.deepStrictEqual(attempts, [], 'topic creation must not begin when subscription listing fails');
  const diagnostic = logs.find((entry) => entry.message === 'shopify_webhook_subscription_list_failed');
  assert.ok(diagnostic, 'initial listing failure must emit a dedicated diagnostic');
  assert.strictEqual(diagnostic.fields.http_status, 403);
  assert.strictEqual(diagnostic.fields.network_code, 'ERR_BAD_REQUEST');
  assert.match(diagnostic.fields.shopify_errors[0].message, /Access denied/);
}

async function verifyRetryCanRecoverAfterShopifyRejection() {
  const { service, attempts, rows } = installMocks({ failTopic: 'ORDERS_CREATE', failTopicOnce: true });
  await assert.rejects(service.reconcileShopifyWebhooks(store), (error) => error.code === 'SHOPIFY_WEBHOOK_RECONCILIATION_INCOMPLETE');
  const firstAttemptCount = attempts.length;
  const result = await service.reconcileShopifyWebhooks(store);
  assert.strictEqual(firstAttemptCount, REQUIRED.length);
  assert.strictEqual(attempts.length, REQUIRED.length * 2);
  assert.deepStrictEqual(result.failures, []);
  assert.strictEqual(rows.get('setup-state:ORDERS_CREATE').status, 'succeeded');
  assert.strictEqual(rows.has('setup-failure:ORDERS_CREATE'), false);
}

async function verifyPersistenceFailureDoesNotBlockRemainingTopics() {
  const { service, attempts } = installMocks({ failPersistenceTopic: 'ORDERS_CREATE' });
  let thrown;
  try {
    await service.reconcileShopifyWebhooks(store);
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, 'persistence failure should be surfaced as incomplete setup');
  assert.deepStrictEqual(attempts, REQUIRED.map(([topic]) => topic), 'database status-write failure must not prevent later Shopify topic attempts');
  assert.ok(thrown.webhookFailures.some((item) => item.topic === 'ORDERS_CREATE'));
}

async function verifyDomainLedgerRecordsWebhookSuccessAndFailure() {
  const { service, domainRows } = installMocks();
  const result = await service.reconcileShopifyWebhooks(store);
  assert.strictEqual(result.required, REQUIRED.length);
  const okRow = domainRows.get(`${store.id}:webhooks`);
  assert.ok(okRow, 'successful webhook reconciliation must write webhooks row to store_sync_domain_states');
  assert.strictEqual(okRow.status, 'ok');
  assert.strictEqual(okRow.pagination_complete, true);
  assert.strictEqual(okRow.records_discovered, REQUIRED.length);

  const failing = installMocks({ failTopic: 'ORDERS_CREATE' });
  await assert.rejects(
    failing.service.reconcileShopifyWebhooks(store),
    (error) => error.code === 'SHOPIFY_WEBHOOK_RECONCILIATION_INCOMPLETE',
  );
  const failRow = failing.domainRows.get(`${store.id}:webhooks`);
  assert.ok(failRow, 'failed webhook reconciliation must record failed webhooks row in store_sync_domain_states');
  assert.strictEqual(failRow.status, 'failed');
  assert.strictEqual(failRow.error_code, 'SHOPIFY_WEBHOOK_RECONCILIATION_INCOMPLETE');
}

async function verifyReadThemesSubscribesThemesPublish() {
  const { service, attempts, rows } = installMocks();
  await service.reconcileShopifyWebhooks({
    ...store,
    granted_scopes: 'read_products,read_themes,write_pixels',
  });
  assert.ok(attempts.includes('THEMES_PUBLISH'), 'THEMES_PUBLISH must be registered when read_themes is granted');
  const regRow = rows.get('gid://shopify/WebhookSubscription/THEMES_PUBLISH');
  assert.ok(regRow);
  assert.strictEqual(regRow.required, false);
  assert.match(regRow.delivery_url, /\/api\/v1\/webhooks\/shopify\/themes\/publish$/);

  // If Shopify rejects THEMES_PUBLISH, core reconciliation must NOT fail.
  const rejected = installMocks({ failTopic: 'THEMES_PUBLISH' });
  const okRes = await rejected.service.reconcileShopifyWebhooks({
    ...store,
    granted_scopes: 'read_products,read_themes',
  });
  assert.strictEqual(okRes.required, REQUIRED.length);
  assert.strictEqual(okRes.failures.length, 0);
}

(async () => {
  await verifyTopicRejectionDoesNotStopOtherTopics();
  await verifyInitialSubscriptionListFailureIsLoggedAndPreserved();
  await verifyRetryCanRecoverAfterShopifyRejection();
  await verifyPersistenceFailureDoesNotBlockRemainingTopics();
  await verifyExactUriMatchDoesNotCreate();
  await verifyLegacyUriIsMigratedInPlaceNotDuplicated();
  await verifyDuplicateLegacySubscriptionsAreCleanedUp();
  await verifyLegacyMigrationRejectionSurfacesTopicFailure();
  await verifyMissingTopicIsCreatedAtCurrentUri();
  await verifyDomainLedgerRecordsWebhookSuccessAndFailure();
  await verifyReadThemesSubscribesThemesPublish();
  console.log('shopifyWebhookService.test.js: all assertions passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

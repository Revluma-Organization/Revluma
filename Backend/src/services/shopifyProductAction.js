'use strict';

const { shopifyGraphql } = require('./shopifyGraphql');
const { CommerceActionError } = require('./commerceActionPolicy');

const SCOPES_QUERY = `query RevlumaCurrentScopes { currentAppInstallation { accessScopes { handle } } }`;
const PRODUCT_QUERY = `query RevlumaActionProduct($id: ID!) { product(id: $id) { id title descriptionHtml } }`;
const UPDATE_MUTATION = `mutation RevlumaUpdateProductDescription($input: ProductInput!) {
  productUpdate(input: $input) { product { id title descriptionHtml } userErrors { field message } }
}`;
const REDIRECTS_LOOKUP_QUERY = `query RevlumaActionUrlRedirects($query: String!) {
  urlRedirects(first: 10, query: $query) { nodes { id path target } }
}`;
const REDIRECT_CREATE_MUTATION = `mutation RevlumaCreateUrlRedirect($urlRedirect: UrlRedirectInput!) {
  urlRedirectCreate(urlRedirect: $urlRedirect) {
    urlRedirect { id path target }
    userErrors { field message }
  }
}`;
const REDIRECT_DELETE_MUTATION = `mutation RevlumaDeleteUrlRedirect($id: ID!) {
  urlRedirectDelete(id: $id) {
    deletedUrlRedirectId
    userErrors { field message }
  }
}`;
const DISCOUNT_NODE_FIELDS = `
  __typename
  ... on DiscountCodeBasic {
    title status startsAt endsAt usageLimit appliesOncePerCustomer asyncUsageCount
    combinesWith { orderDiscounts productDiscounts shippingDiscounts }
    customerGets {
      value {
        ... on DiscountPercentage { percentage }
        ... on DiscountAmount { amount { amount currencyCode } }
      }
    }
    codes(first: 10) { nodes { code } }
  }
  ... on DiscountCodeBxgy {
    title status startsAt endsAt usageLimit asyncUsageCount
    combinesWith { orderDiscounts productDiscounts shippingDiscounts }
    codes(first: 10) { nodes { code } }
  }
  ... on DiscountCodeFreeShipping {
    title status startsAt endsAt usageLimit appliesOncePerCustomer asyncUsageCount
    combinesWith { orderDiscounts productDiscounts shippingDiscounts }
    codes(first: 10) { nodes { code } }
  }
`;
const DISCOUNT_NODE_QUERY = `query RevlumaActionDiscountNode($id: ID!) {
  discountNode(id: $id) {
    id
    discount { ${DISCOUNT_NODE_FIELDS} }
  }
}`;
const DISCOUNT_NODES_LIST_QUERY = `query RevlumaActionDiscountNodes($first: Int!) {
  discountNodes(first: $first) {
    nodes {
      id
      discount { ${DISCOUNT_NODE_FIELDS} }
    }
  }
}`;
const DISCOUNT_DEACTIVATE_MUTATION = `mutation RevlumaDeactivateDiscountCode($id: ID!) {
  discountCodeDeactivate(id: $id) {
    codeDiscountNode { id }
    userErrors { field message }
  }
}`;
const DISCOUNT_ACTIVATE_MUTATION = `mutation RevlumaActivateDiscountCode($id: ID!) {
  discountCodeActivate(id: $id) {
    codeDiscountNode { id }
    userErrors { field message }
  }
}`;
const DISCOUNT_BASIC_UPDATE_MUTATION = `mutation RevlumaUpdateBasicDiscountCode($id: ID!, $basicCodeDiscount: DiscountCodeBasicInput!) {
  discountCodeBasicUpdate(id: $id, basicCodeDiscount: $basicCodeDiscount) {
    codeDiscountNode { id discount { ${DISCOUNT_NODE_FIELDS} } }
    userErrors { field message }
  }
}`;
const DISCOUNT_BXGY_UPDATE_MUTATION = `mutation RevlumaUpdateBxgyDiscountCode($id: ID!, $bxgyCodeDiscount: DiscountCodeBxgyInput!) {
  discountCodeBxgyUpdate(id: $id, bxgyCodeDiscount: $bxgyCodeDiscount) {
    codeDiscountNode { id discount { ${DISCOUNT_NODE_FIELDS} } }
    userErrors { field message }
  }
}`;
const DISCOUNT_FREE_SHIPPING_UPDATE_MUTATION = `mutation RevlumaUpdateFreeShippingDiscountCode($id: ID!, $freeShippingCodeDiscount: DiscountCodeFreeShippingInput!) {
  discountCodeFreeShippingUpdate(id: $id, freeShippingCodeDiscount: $freeShippingCodeDiscount) {
    codeDiscountNode { id discount { ${DISCOUNT_NODE_FIELDS} } }
    userErrors { field message }
  }
}`;
const COLLECTIONS_QUERY = `query RevlumaCollections($first: Int!, $after: String) {
  collections(first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id title handle description sortOrder productsCount { count } ruleSet { appliedDisjunctively rules { column relation condition } } updatedAt }
  }
}`;
const PRODUCT_VISIBILITY_QUERY = `query RevlumaActionProductVisibility($id: ID!) {
  product(id: $id) { id title handle status tags totalInventory }
}`;
const PRODUCT_VISIBILITY_MUTATION = `mutation RevlumaUpdateProductVisibility($input: ProductInput!) {
  productUpdate(input: $input) {
    product { id title handle status tags }
    userErrors { field message }
  }
}`;
const SHOP_POLICIES_QUERY = `query RevlumaActionShopPolicies {
  shop {
    shopPolicies { id type title body url }
  }
}`;
const SHOP_POLICY_UPDATE_MUTATION = `mutation RevlumaUpdateShopPolicy($shopPolicy: ShopPolicyInput!) {
  shopPolicyUpdate(shopPolicy: $shopPolicy) {
    shopPolicy { id type title body url }
    userErrors { field message }
  }
}`;

function graph(store, query, variables, graphql) {
  return (graphql || shopifyGraphql)(store, query, variables);
}

async function liveScopes(store, graphql) {
  const data = await graph(store, SCOPES_QUERY, {}, graphql);
  const scopes = data?.currentAppInstallation?.accessScopes;
  if (!Array.isArray(scopes)) throw new CommerceActionError('SHOPIFY_SCOPE_CHECK_UNAVAILABLE', 'Shopify did not confirm the installation access scopes.', 502);
  return scopes.map(item => String(item.handle || '')).filter(Boolean);
}

async function requireLiveScope(store, requiredScope, graphql) {
  const scopes = await liveScopes(store, graphql);
  const satisfied = scopes.includes(requiredScope) || (requiredScope.startsWith('read_') && scopes.includes(`write_${requiredScope.slice(5)}`));
  if (!satisfied) {
    throw new CommerceActionError('REQUIRED_SCOPE_NOT_GRANTED', `The live Shopify installation does not grant ${requiredScope}. Reauthorization is required; no mutation was attempted.`, 403);
  }
  return scopes;
}

async function readProduct(store, id, graphql) {
  const data = await graph(store, PRODUCT_QUERY, { id }, graphql);
  const product = data?.product;
  if (!product || product.id !== id || typeof product.descriptionHtml !== 'string') {
    throw new CommerceActionError('PRODUCT_NOT_READABLE', 'Shopify did not return a readable product matching the requested GID.', 404);
  }
  return { id: product.id, title: String(product.title || ''), description: product.descriptionHtml };
}

async function updateProductDescription(store, id, description, graphql) {
  let data;
  try {
    data = await graph(store, UPDATE_MUTATION, { input: { id, descriptionHtml: description } }, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm the mutation outcome. Reconcile the product before any further action.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.productUpdate;
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_PRODUCT_UPDATE_REJECTED', 'Shopify rejected the product update without applying it.', 422);
  }
  const product = payload?.product;
  if (!product || product.id !== id || product.descriptionHtml !== description) {
    throw new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not return a product matching the intended update. Reconciliation is required.', 502);
  }
  return { id: product.id, title: String(product.title || ''), description: product.descriptionHtml };
}

async function findUrlRedirectByPath(store, path, graphql) {
  const query = `path:${JSON.stringify(String(path))}`;
  const data = await graph(store, REDIRECTS_LOOKUP_QUERY, { query }, graphql);
  const nodes = data?.urlRedirects?.nodes;
  if (!Array.isArray(nodes)) {
    throw new CommerceActionError('REDIRECT_READ_INVALID', 'Shopify did not return URL redirects for collision checking.', 502);
  }
  return nodes.find(node => String(node?.path || '') === String(path)) || null;
}

async function createUrlRedirect(store, path, target, graphql) {
  let data;
  try {
    data = await graph(store, REDIRECT_CREATE_MUTATION, { urlRedirect: { path, target } }, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm redirect creation. Reconcile before retrying.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.urlRedirectCreate;
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_REDIRECT_CREATE_REJECTED', payload.userErrors[0]?.message || 'Shopify rejected the URL redirect creation.', 422);
  }
  const redirect = payload?.urlRedirect;
  if (!redirect?.id || redirect.path !== path || redirect.target !== target) {
    throw new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm the created redirect details.', 502);
  }
  return redirect;
}

async function deleteUrlRedirect(store, redirectId, graphql) {
  let data;
  try {
    data = await graph(store, REDIRECT_DELETE_MUTATION, { id: redirectId }, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm redirect deletion. Reconcile before retrying.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.urlRedirectDelete;
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_REDIRECT_DELETE_REJECTED', payload.userErrors[0]?.message || 'Shopify rejected redirect rollback.', 422);
  }
  return { deletedUrlRedirectId: payload?.deletedUrlRedirectId || redirectId };
}

function normalizeDiscountNode(node) {
  const discount = node?.discount;
  if (!node?.id || !discount || !discount.status) return null;
  return {
    id: node.id,
    typename: String(discount.__typename || 'DiscountCodeNode'),
    title: String(discount.title || ''),
    status: String(discount.status || ''),
    startsAt: discount.startsAt || null,
    endsAt: discount.endsAt || null,
    usageLimit: Number.isInteger(discount.usageLimit) ? discount.usageLimit : null,
    appliesOncePerCustomer: typeof discount.appliesOncePerCustomer === 'boolean' ? discount.appliesOncePerCustomer : null,
    asyncUsageCount: Number.isFinite(Number(discount.asyncUsageCount)) ? Number(discount.asyncUsageCount) : null,
    combinesWith: discount.combinesWith ? {
      orderDiscounts: Boolean(discount.combinesWith.orderDiscounts),
      productDiscounts: Boolean(discount.combinesWith.productDiscounts),
      shippingDiscounts: Boolean(discount.combinesWith.shippingDiscounts),
    } : null,
    codes: Array.isArray(discount.codes?.nodes) ? discount.codes.nodes.map(c => c.code).filter(Boolean) : [],
    rawDiscount: discount,
  };
}

async function readDiscountNode(store, id, graphql) {
  const data = await graph(store, DISCOUNT_NODE_QUERY, { id }, graphql);
  const formatted = normalizeDiscountNode(data?.discountNode);
  if (!formatted) {
    throw new CommerceActionError('DISCOUNT_NOT_READABLE', 'Shopify did not return a readable code discount matching this ID.', 404);
  }
  return formatted;
}

async function listDiscountNodesLive(store, { first = 50 } = {}, graphql) {
  const data = await graph(store, DISCOUNT_NODES_LIST_QUERY, { first }, graphql);
  const nodes = data?.discountNodes?.nodes;
  if (!Array.isArray(nodes)) {
    throw new CommerceActionError('DISCOUNT_NODES_READ_INVALID', 'Shopify did not return readable discount nodes.', 502);
  }
  return nodes.map(normalizeDiscountNode).filter(Boolean);
}

async function updateDiscountCodeGuardrails(store, id, typename, patch, graphql) {
  const kind = String(typename || 'DiscountCodeBasic');
  const inputPayload = {};
  if (Object.prototype.hasOwnProperty.call(patch, 'endsAt')) inputPayload.endsAt = patch.endsAt;
  if (Object.prototype.hasOwnProperty.call(patch, 'usageLimit')) inputPayload.usageLimit = patch.usageLimit;
  if (patch.combinesWith && typeof patch.combinesWith === 'object') {
    inputPayload.combinesWith = {
      orderDiscounts: Boolean(patch.combinesWith.orderDiscounts),
      productDiscounts: Boolean(patch.combinesWith.productDiscounts),
      shippingDiscounts: Boolean(patch.combinesWith.shippingDiscounts),
    };
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'appliesOncePerCustomer') && kind !== 'DiscountCodeBxgy') {
    inputPayload.appliesOncePerCustomer = Boolean(patch.appliesOncePerCustomer);
  }

  let mutation;
  let rootKey;
  let variables;
  if (kind === 'DiscountCodeBxgy') {
    mutation = DISCOUNT_BXGY_UPDATE_MUTATION;
    rootKey = 'discountCodeBxgyUpdate';
    variables = { id, bxgyCodeDiscount: inputPayload };
  } else if (kind === 'DiscountCodeFreeShipping') {
    mutation = DISCOUNT_FREE_SHIPPING_UPDATE_MUTATION;
    rootKey = 'discountCodeFreeShippingUpdate';
    variables = { id, freeShippingCodeDiscount: inputPayload };
  } else {
    mutation = DISCOUNT_BASIC_UPDATE_MUTATION;
    rootKey = 'discountCodeBasicUpdate';
    variables = { id, basicCodeDiscount: inputPayload };
  }

  let data;
  try {
    data = await graph(store, mutation, variables, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm discount guardrail update. Reconcile before retrying.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.[rootKey];
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_DISCOUNT_UPDATE_REJECTED', payload.userErrors[0]?.message || 'Shopify rejected discount guardrail update.', 422);
  }
  const updatedNode = normalizeDiscountNode(payload?.codeDiscountNode);
  return updatedNode || { id };
}

async function deactivateDiscountCode(store, id, graphql) {
  let data;
  try {
    data = await graph(store, DISCOUNT_DEACTIVATE_MUTATION, { id }, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm discount deactivation. Reconcile before retrying.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.discountCodeDeactivate;
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_DISCOUNT_UPDATE_REJECTED', payload.userErrors[0]?.message || 'Shopify rejected discount deactivation.', 422);
  }
  return { id: payload?.codeDiscountNode?.id || id };
}

async function activateDiscountCode(store, id, graphql) {
  let data;
  try {
    data = await graph(store, DISCOUNT_ACTIVATE_MUTATION, { id }, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm discount reactivation. Reconcile before retrying.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.discountCodeActivate;
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_DISCOUNT_UPDATE_REJECTED', payload.userErrors[0]?.message || 'Shopify rejected discount reactivation.', 422);
  }
  return { id: payload?.codeDiscountNode?.id || id };
}

function collectionNode(node) {
  if (!node?.id || typeof node.title !== 'string') return null;
  return {
    id: node.id,
    title: node.title,
    handle: String(node.handle || ''),
    description: String(node.description || ''),
    sort_order: node.sortOrder || null,
    product_count: Number(node.productsCount?.count || 0),
    smart_rules: node.ruleSet ? {
      applied_disjunctively: Boolean(node.ruleSet.appliedDisjunctively),
      rules: (node.ruleSet.rules || []).map(rule => ({ column: rule.column, relation: rule.relation, condition: rule.condition })),
    } : null,
    updated_at: node.updatedAt || null,
  };
}

async function listCollections(store, { first = 50, after = null } = {}, graphql) {
  const data = await graph(store, COLLECTIONS_QUERY, { first, after }, graphql);
  const connection = data?.collections;
  if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
    throw new CommerceActionError('COLLECTIONS_READ_INVALID', 'Shopify returned an invalid collections response.', 502);
  }
  return {
    collections: connection.nodes.map(collectionNode).filter(Boolean),
    page_info: { has_next_page: Boolean(connection.pageInfo.hasNextPage), end_cursor: connection.pageInfo.endCursor || null },
  };
}

async function readProductVisibility(store, id, graphql) {
  const data = await graph(store, PRODUCT_VISIBILITY_QUERY, { id }, graphql);
  const product = data?.product;
  if (!product || product.id !== id || !product.status) {
    throw new CommerceActionError('PRODUCT_NOT_READABLE', 'Shopify did not return a readable product matching the requested GID.', 404);
  }
  return {
    id: product.id,
    title: String(product.title || ''),
    handle: String(product.handle || ''),
    status: String(product.status || '').toUpperCase(),
    tags: Array.isArray(product.tags) ? product.tags.map(String) : [],
    totalInventory: Number.isFinite(Number(product.totalInventory)) ? Number(product.totalInventory) : null,
  };
}

async function updateProductVisibility(store, id, patch, graphql) {
  const input = { id };
  if (patch.status) input.status = String(patch.status).toUpperCase();
  if (Array.isArray(patch.tags)) input.tags = patch.tags.map(String);

  let data;
  try {
    data = await graph(store, PRODUCT_VISIBILITY_MUTATION, { input }, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm the product visibility update. Reconcile before retrying.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.productUpdate;
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_PRODUCT_UPDATE_REJECTED', payload.userErrors[0]?.message || 'Shopify rejected the product visibility update.', 422);
  }
  const product = payload?.product;
  if (!product || product.id !== id) {
    throw new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not return a product matching the visibility update.', 502);
  }
  return {
    id: product.id,
    title: String(product.title || ''),
    handle: String(product.handle || ''),
    status: String(product.status || '').toUpperCase(),
    tags: Array.isArray(product.tags) ? product.tags.map(String) : [],
  };
}

async function readShopPolicies(store, graphql) {
  const data = await graph(store, SHOP_POLICIES_QUERY, {}, graphql);
  const policies = data?.shop?.shopPolicies;
  if (!Array.isArray(policies)) {
    throw new CommerceActionError('SHOP_POLICIES_READ_INVALID', 'Shopify did not return readable store policies.', 502);
  }
  return policies.map(item => ({
    id: item?.id || null,
    type: String(item?.type || '').toUpperCase(),
    title: String(item?.title || ''),
    body: typeof item?.body === 'string' ? item.body : '',
    url: item?.url || null,
  }));
}

async function updateShopPolicy(store, policyType, body, graphql) {
  let data;
  try {
    data = await graph(store, SHOP_POLICY_UPDATE_MUTATION, { shopPolicy: { type: policyType, body } }, graphql);
  } catch (cause) {
    const error = new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not confirm the store policy update. Reconcile before retrying.', 502);
    error.causeCode = cause?.code || null;
    throw error;
  }
  const payload = data?.shopPolicyUpdate;
  if (Array.isArray(payload?.userErrors) && payload.userErrors.length) {
    throw new CommerceActionError('SHOPIFY_POLICY_UPDATE_REJECTED', payload.userErrors[0]?.message || 'Shopify rejected the store policy update.', 422);
  }
  const policy = payload?.shopPolicy;
  if (!policy || String(policy.type || '').toUpperCase() !== policyType) {
    throw new CommerceActionError('SHOPIFY_MUTATION_OUTCOME_UNCERTAIN', 'Shopify did not return the updated store policy.', 502);
  }
  return {
    id: policy.id || null,
    type: String(policy.type || '').toUpperCase(),
    title: String(policy.title || ''),
    body: typeof policy.body === 'string' ? policy.body : '',
    url: policy.url || null,
  };
}

module.exports = {
  SCOPES_QUERY,
  PRODUCT_QUERY,
  UPDATE_MUTATION,
  PRODUCT_VISIBILITY_QUERY,
  PRODUCT_VISIBILITY_MUTATION,
  SHOP_POLICIES_QUERY,
  SHOP_POLICY_UPDATE_MUTATION,
  REDIRECTS_LOOKUP_QUERY,
  REDIRECT_CREATE_MUTATION,
  REDIRECT_DELETE_MUTATION,
  DISCOUNT_NODE_QUERY,
  DISCOUNT_NODES_LIST_QUERY,
  DISCOUNT_DEACTIVATE_MUTATION,
  DISCOUNT_ACTIVATE_MUTATION,
  DISCOUNT_BASIC_UPDATE_MUTATION,
  DISCOUNT_BXGY_UPDATE_MUTATION,
  DISCOUNT_FREE_SHIPPING_UPDATE_MUTATION,
  COLLECTIONS_QUERY,
  liveScopes,
  requireLiveScope,
  readProduct,
  updateProductDescription,
  readProductVisibility,
  updateProductVisibility,
  readShopPolicies,
  updateShopPolicy,
  findUrlRedirectByPath,
  createUrlRedirect,
  deleteUrlRedirect,
  normalizeDiscountNode,
  readDiscountNode,
  listDiscountNodesLive,
  deactivateDiscountCode,
  activateDiscountCode,
  updateDiscountCodeGuardrails,
  listCollections,
  collectionNode,
};

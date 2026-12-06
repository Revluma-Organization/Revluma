const {
  rebuildBusinessState,
  evaluateRecommendationOutcomes,
} = require('../services/mlService');
const { prisma } = require('../configs/database');
const { syncShopifyStore } = require('../services/shopifyService');

function gatewayStatus(result) {
  if (result.success) return 200;

  switch (result.error?.code) {
    case 'INTELLIGENCE_INVALID_REQUEST':
      return 400;
    case 'INTELLIGENCE_AUTH_FAILED':
      return 502;
    case 'INTELLIGENCE_TIMEOUT':
    case 'INTELLIGENCE_UNAVAILABLE':
    case 'INTELLIGENCE_NOT_CONFIGURED':
      return 503;
    default:
      return 502;
  }
}

function sendGatewayResult(res, result) {
  return res.status(gatewayStatus(result)).json(result);
}

exports.rebuildBusinessState = async (req, res, next) => {
  try {
    const { organization_id: organizationId, organizationId: camelCaseId } = req.body || {};
    const result = await rebuildBusinessState({
      organizationId: organizationId || camelCaseId,
      correlationId: req.get('x-correlation-id'),
    });

    return sendGatewayResult(res, result);
  } catch (error) {
    return next(error);
  }
};

exports.evaluateRecommendationOutcomes = async (req, res, next) => {
  try {
    const rawLimit = req.body?.limit ?? 100;
    const limit = typeof rawLimit === 'string' && rawLimit.trim() !== ''
      ? Number(rawLimit)
      : rawLimit;

    const result = await evaluateRecommendationOutcomes({
      limit,
      correlationId: req.get('x-correlation-id'),
    });

    return sendGatewayResult(res, result);
  } catch (error) {
    return next(error);
  }
};

exports.syncStore = async (req, res, next) => {
  try {
    const { store_id: storeId, platform = 'shopify' } = req.body || {};
    if (typeof storeId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(storeId)) {
      return res.status(400).json({ success: false, error: 'A valid store_id is required.' });
    }
    if (platform !== 'shopify') {
      return res.status(400).json({ success: false, error: 'Only Shopify synchronization is currently supported.' });
    }
    const store = await prisma.stores.findFirst({
      where: { id: storeId, platform: 'shopify', status: { not: 'deleted' } },
    });
    if (!store) {
      return res.status(404).json({ success: false, error: 'Store not found.' });
    }
    const result = await syncShopifyStore(store);
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /internal/billing/disputes
 *
 * Open chargebacks, newest deadline first, with the hours left to answer.
 *
 * Paystack auto-accepts an unanswered Nigerian chargeback after 16 hours and
 * takes the money back. Before this endpoint the only notification was an email,
 * so a dispute opened on a Friday night was lost by default. This makes the
 * clock readable from outside the product — a monitor, a cron, or a human with
 * curl — which is the cheapest insurance against that failure.
 */
exports.listOpenDisputes = async (req, res, next) => {
  try {
    const { openDisputes } = require('../services/billingReversals');
    const disputes = await openDisputes(prisma);
    const overdue = disputes.filter((d) => d.hours_left !== null && d.hours_left <= 0);
    return res.status(200).json({
      success: true,
      data: disputes,
      summary: { open: disputes.length, overdue: overdue.length },
    });
  } catch (error) {
    next(error);
  }
};

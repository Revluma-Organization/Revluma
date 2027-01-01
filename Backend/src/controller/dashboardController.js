const { requireMembership } = require('../utils/organizationContext');
const prisma = require("../configs/database").prisma;
const { revalidate } = require('../utils/httpRevalidation');
const { formatMoney } = require('../utils/currencyFormat');

const getUserOrganization = async (userId, organizationId) => {
  const membership = await requireMembership(prisma, userId, organizationId);
  return { id: membership.organization_id };
};

const getOrgStoreIds = async (orgId) => {
  const stores = await prisma.stores.findMany({
    where: { organization_id: orgId },
    select: { id: true },
  });
  return stores.map((s) => s.id);
};

/**
 * The store's default currency (Shopify shop currency, synced into
 * store_profiles). Null when the organization's stores disagree or none is
 * known: amounts are then shown without a sign rather than as dollars.
 */
const getStoreCurrency = async (storeIds) => {
  if (!storeIds.length) return null;
  const profiles = await prisma.store_profiles.findMany({
    where: { store_id: { in: storeIds } },
    select: { currency_code: true },
  }).catch(() => []);
  const codes = [...new Set(profiles.map((p) => String(p.currency_code || '').toUpperCase()).filter(Boolean))];
  return codes.length === 1 ? codes[0] : null;
};

const money = (value, currency) => formatMoney(Number(value) || 0, currency) ?? (Number(value) || 0).toLocaleString('en-US');

exports.getKpis = async (req, res, next) => {
  try {
    const org = await getUserOrganization(req.user.id, req.user.tenantId);
    if (!org) {
      return res.status(200).json({
        success: true,
        data: { kpi: emptyKpis() },
      });
    }

    const storeIds = await getOrgStoreIds(org.id);

    const [
      recoveredOrders,
      totalAbandoned,
      activeCustomers,
      atRiskCarts,
      storeCurrency,
    ] = await Promise.all([
      prisma.orders.aggregate({
        where: {
          store_id: { in: storeIds },
          recovery_status: "recovered",
        },
        _sum: { total: true },
        _count: true,
      }),
      prisma.abandoned_carts.count({
        where: {
          store_id: { in: storeIds },
          OR: [
            { status: "abandoned", recovered_at: null, updated_at: { lte: new Date(Date.now() - 15 * 60 * 1000) } },
            { status: "pending", recovered_at: null, updated_at: { lte: new Date(Date.now() - 15 * 60 * 1000) } },
            { status: { in: ["in_sequence", "recovered"] } },
          ],
        },
      }),
      prisma.customers.count({
        where: { store_id: { in: storeIds }, status: "active" },
      }),
      prisma.abandoned_carts.aggregate({
        where: {
          store_id: { in: storeIds },
          OR: [
            { status: "abandoned", recovered_at: null, updated_at: { lte: new Date(Date.now() - 15 * 60 * 1000) } },
            { status: "pending", recovered_at: null, updated_at: { lte: new Date(Date.now() - 15 * 60 * 1000) } },
          ],
        },
        _sum: { cart_value: true },
      }),
      getStoreCurrency(storeIds),
    ]);

    const recoveredCount = recoveredOrders._count;
    const recoveryRate =
      totalAbandoned > 0
        ? ((recoveredCount / totalAbandoned) * 100).toFixed(1) + "%"
        : "0%";
    const recoveredRevenue = Number(recoveredOrders._sum.total || 0);
    const riskValue = Number(atRiskCarts._sum.cart_value || 0);

    const kpi = [
      {
        id: "rev",
        label: "Revenue Recovered",
        value: money(recoveredRevenue, storeCurrency),
        delta: recoveredRevenue > 0 ? "+" : "0",
        dir: recoveredRevenue > 0 ? "up" : "neutral",
        bench: "avg +12%",
        color: "green",
        iconKey: "dollar",
        zero: recoveredRevenue === 0,
      },
      {
        id: "carts",
        label: "Abandoned Carts",
        value: totalAbandoned.toString(),
        delta: "0 today",
        dir: "neutral",
        atRisk: `${money(riskValue, storeCurrency)} at risk`,
        color: "amber",
        iconKey: "cart",
        zero: totalAbandoned === 0,
      },
      {
        id: "rate",
        label: "Recovery Rate",
        value: recoveryRate,
        delta: totalAbandoned > 0 ? "+" : "0",
        dir: totalAbandoned > 0 ? "up" : "neutral",
        bench: "top: 28%",
        color: "blue",
        iconKey: "trend",
        zero: totalAbandoned === 0,
      },
      {
        id: "subs",
        label: "Active Subscribers",
        value: activeCustomers.toLocaleString(),
        delta: "0 this wk",
        dir: "neutral",
        bench: "list growth",
        color: "purple",
        iconKey: "users",
        zero: activeCustomers === 0,
      },
      {
        id: "risk",
        label: "Revenue at Risk",
        value: money(riskValue, storeCurrency),
        delta: "Active now",
        dir: "neutral",
        bench: "open carts",
        color: "red",
        iconKey: "alert",
        zero: riskValue === 0,
      },
      {
        id: "score",
        label: "Opportunity Score",
        value: totalAbandoned > 0 ? "50/100" : "0/100",
        delta: totalAbandoned > 0 ? "Medium" : "Low",
        dir: totalAbandoned > 0 ? "neutral" : "neutral",
        bench: "top 15%",
        color: "purple",
        iconKey: "star",
        zero: totalAbandoned === 0,
      },
    ];

    return res.status(200).json({ success: true, data: { kpi } });
  } catch (error) {
    next(error);
  }
};

exports.getChart = async (req, res, next) => {
  try {
    const org = await getUserOrganization(req.user.id, req.user.tenantId);
    if (!org) {
      return res.status(200).json({
        success: true,
        data: { chart: emptyChart() },
      });
    }

    const storeIds = await getOrgStoreIds(org.id);
    if (storeIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: { chart: emptyChart() },
      });
    }

    const now = new Date();
    const days90 = new Date(now);
    days90.setDate(days90.getDate() - 90);

    const [orders, carts] = await Promise.all([
      prisma.orders.findMany({
        where: {
          store_id: { in: storeIds },
          ordered_at: { gte: days90 },
        },
        select: { ordered_at: true, total: true, recovery_status: true },
      }),
      prisma.abandoned_carts.findMany({
        where: {
          store_id: { in: storeIds },
          abandoned_at: { gte: days90 },
        },
        select: { abandoned_at: true, cart_value: true },
      }),
    ]);

    const chart = buildChartData(orders, carts);
    return res.status(200).json({ success: true, data: { chart } });
  } catch (error) {
    next(error);
  }
};

exports.getActivity = async (req, res, next) => {
  try {
    const org = await getUserOrganization(req.user.id, req.user.tenantId);
    if (!org) {
      return res.status(200).json({
        success: true,
        data: { activity: [] },
      });
    }

    const storeIds = await getOrgStoreIds(org.id);
    if (storeIds.length === 0) {
      return res.status(200).json({
        success: true,
        data: { activity: [] },
      });
    }

    const storeCurrency = await getStoreCurrency(storeIds);
    const events = await prisma.events.findMany({
      where: {
        store_id: { in: storeIds },
        event_type: { in: ["cart_recovered", "cart_abandoned", "email_capture"] },
      },
      orderBy: { created_at: "desc" },
      take: 20,
      select: {
        id: true,
        event_type: true,
        payload: true,
        created_at: true,
        stores: { select: { shop_domain: true } },
      },
    });

    const activity = events.map((e) => ({
      id: e.id,
      name: "Store",
      initials: "ST",
      text: formatEventText(e.event_type, e.payload),
      amt: formatEventAmt(e.event_type, e.payload, storeCurrency),
      time: formatTime(e.created_at),
      tag: formatEventTag(e.event_type),
    }));

    return res.status(200).json({ success: true, data: { activity } });
  } catch (error) {
    next(error);
  }
};

function emptyKpis() {
  return [
    { id: "rev", label: "Revenue Recovered", value: "0", delta: "0", dir: "neutral", bench: "avg +12%", color: "green", iconKey: "dollar", zero: true },
    { id: "carts", label: "Abandoned Carts", value: "0", delta: "0 today", dir: "neutral", atRisk: "0 at risk", color: "amber", iconKey: "cart", zero: true },
    { id: "rate", label: "Recovery Rate", value: "0%", delta: "0", dir: "neutral", bench: "top: 28%", color: "blue", iconKey: "trend", zero: true },
    { id: "subs", label: "Active Subscribers", value: "0", delta: "0 this wk", dir: "neutral", bench: "list growth", color: "purple", iconKey: "users", zero: true },
    { id: "risk", label: "Revenue at Risk", value: "0", delta: "Active now", dir: "neutral", bench: "open carts", color: "red", iconKey: "alert", zero: true },
    { id: "score", label: "Opportunity Score", value: "0/100", delta: "Low", dir: "neutral", bench: "top 15%", color: "purple", iconKey: "star", zero: true },
  ];
}

function emptyChart() {
  const days7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    return { label: d.toLocaleDateString("en-US", { weekday: "short" }), abandoned: 0, recovered: 0, revenue: 0 };
  });
  const weeks4 = Array.from({ length: 4 }, (_, i) => ({
    label: `W${i + 1}`, abandoned: 0, recovered: 0, revenue: 0,
  }));
  const months3 = Array.from({ length: 3 }, (_, i) => {
    const d = new Date();
    d.setMonth(d.getMonth() - (2 - i));
    return { label: d.toLocaleDateString("en-US", { month: "short" }), abandoned: 0, recovered: 0, revenue: 0 };
  });

  return { "7d": days7, "30d": weeks4, "90d": months3 };
}

function buildChartData(orders, carts) {
  const now = new Date();

  const days7 = [];
  const weeks4 = [];
  const months3 = [];

  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const key = d.toISOString().split("T")[0];
    const label = d.toLocaleDateString("en-US", { weekday: "short" });

    const dayOrders = orders.filter((o) => o.ordered_at.toISOString().split("T")[0] === key);
    const dayCarts = carts.filter((c) => c.abandoned_at.toISOString().split("T")[0] === key);

    const abandoned = dayCarts.length;
    const recovered = dayOrders.filter((o) => o.recovery_status === "recovered").length;
    const revenue = dayOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);

    days7.push({ label, abandoned, recovered, revenue: Math.round(revenue) });
  }

  for (let w = 0; w < 4; w++) {
    const start = new Date(now);
    start.setDate(start.getDate() - 27 + w * 7);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    end.setHours(23, 59, 59, 999);

    const weekOrders = orders.filter((o) => o.ordered_at >= start && o.ordered_at <= end);
    const weekCarts = carts.filter((c) => c.abandoned_at >= start && c.abandoned_at <= end);

    const abandoned = weekCarts.length;
    const recovered = weekOrders.filter((o) => o.recovery_status === "recovered").length;
    const revenue = weekOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);

    weeks4.push({
      label: `W${w + 1}`,
      abandoned,
      recovered,
      revenue: Math.round(revenue),
    });
  }

  for (let m = 2; m >= 0; m--) {
    const monthStart = new Date(now.getFullYear(), now.getMonth() - m, 1);
    const monthEnd = new Date(now.getFullYear(), now.getMonth() - m + 1, 0, 23, 59, 59);

    const monthOrders = orders.filter((o) => o.ordered_at >= monthStart && o.ordered_at <= monthEnd);
    const monthCarts = carts.filter((c) => c.abandoned_at >= monthStart && c.abandoned_at <= monthEnd);

    const abandoned = monthCarts.length;
    const recovered = monthOrders.filter((o) => o.recovery_status === "recovered").length;
    const revenue = monthOrders.reduce((sum, o) => sum + Number(o.total || 0), 0);

    months3.push({
      label: monthStart.toLocaleDateString("en-US", { month: "short" }),
      abandoned,
      recovered,
      revenue: Math.round(revenue),
    });
  }

  return { "7d": days7, "30d": weeks4, "90d": months3 };
}

function formatEventText(eventType, payload) {
  if (eventType === "cart_recovered") return "Cart recovered";
  if (eventType === "cart_abandoned") return "New abandoned cart";
  if (eventType === "email_capture") return "New subscriber";
  return "Activity";
}

function formatEventAmt(eventType, payload, storeCurrency) {
  if (eventType === "cart_recovered" || eventType === "cart_abandoned") {
    return money(payload?.cart_value || 0, payload?.currency || storeCurrency);
  }
  if (eventType === "email_capture") return "—";
  return "—";
}

function formatTime(date) {
  const diff = Date.now() - new Date(date).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

function formatEventTag(eventType) {
  if (eventType === "cart_recovered") return "recovery";
  if (eventType === "cart_abandoned") return "cart";
  if (eventType === "email_capture") return "subscribe";
  return "campaign";
}
exports.getCartRecovery = async (req, res, next) => {
  try {
    const org = await getUserOrganization(req.user.id, req.user.tenantId);
    const storeIds = org ? await getOrgStoreIds(org.id) : [];
    if (!storeIds.length) {
      // Polled every 15s by cart recovery: revalidate instead of re-sending.
      revalidate(res);
      return res.status(200).json({ success: true, data: { carts: [], stats: { total_abandoned: 0, total_recovered: 0, recovery_rate: 0 } } });
    }
    // A checkout only qualifies after 15 minutes without activity. Legacy 'abandoned' rows
    // are subject to the same gate, preventing premature display after rollout.
    const inactivityCutoff = new Date(Date.now() - 15 * 60 * 1000);
    const where = { store_id: { in: storeIds }, OR: [
      { status: 'pending', recovered_at: null, updated_at: { lte: inactivityCutoff } },
      { status: 'abandoned', recovered_at: null, updated_at: { lte: inactivityCutoff } },
      { status: { in: ['in_sequence', 'recovered', 'lost'] } },
    ] };
    const [carts, grouped, storeCurrency] = await Promise.all([
      prisma.abandoned_carts.findMany({
        where, orderBy: { abandoned_at: 'desc' }, take: 200,
        select: {
          id: true, store_id: true, cart_value: true, currency: true, status: true, abandoned_at: true,
          recovery_url: true,
          customers: { select: { full_name: true, email: true, consent_email: true } },
        },
      }),
      prisma.abandoned_carts.groupBy({ by: ['status'], where, _count: { _all: true } }),
      getStoreCurrency(storeIds),
    ]);
    const total = grouped.reduce((sum, row) => sum + row._count._all, 0);
    const recovered = grouped.find(row => row.status === 'recovered')?._count._all || 0;
    revalidate(res);
    return res.status(200).json({ success: true, data: {
      store_id: carts[0]?.store_id || storeIds[0] || null,
      actions_enabled: process.env.COMMERCE_ACTIONS_ENABLED === 'true',
      currency: storeCurrency,
      stats: { total_abandoned: total, total_recovered: recovered, recovery_rate: total ? Number((recovered * 100 / total).toFixed(1)) : 0 },
      carts: carts.map(cart => ({
        id: cart.id,
        store_id: cart.store_id,
        customer_name: cart.customers?.full_name || cart.customers?.email || 'Guest checkout',
        has_customer_email: Boolean(cart.customers?.email),
        email_consented: Boolean(cart.customers?.consent_email),
        recovery_url: cart.recovery_url || null,
        cart_value: Number(cart.cart_value),
        currency: cart.currency || storeCurrency,
        status: cart.status === 'pending' ? 'abandoned' : cart.status,
        abandoned_at: cart.abandoned_at,
      })),
    } });
  } catch (error) { next(error); }
};

exports.triggerCartRecoveryAction = async (req, res, next) => {
  try {
    const cartId = String(req.params.id || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(cartId)) {
      return res.status(400).json({ success: false, error: 'Invalid cart identifier.' });
    }
    const org = await getUserOrganization(req.user.id, req.user.tenantId);
    const storeIds = org ? await getOrgStoreIds(org.id) : [];
    const cart = await prisma.abandoned_carts.findFirst({
      where: { id: cartId, store_id: { in: storeIds } },
      select: {
        id: true, store_id: true, status: true, cart_value: true, currency: true, recovery_url: true,
        customers: { select: { email: true, full_name: true, consent_email: true } },
        stores: { select: { shop_domain: true } },
      },
    });
    if (!cart) return res.status(404).json({ success: false, error: 'Abandoned cart not found.' });

    const rawMode = String(req.body?.action || req.body?.mode || 'queue_recovery').trim();
    const mode = rawMode === 'mark_recovered' ? 'mark_recovered' : 'queue_recovery';
    const nextStatus = mode === 'mark_recovered' ? 'recovered' : 'in_sequence';
    await prisma.abandoned_carts.update({
      where: { id: cart.id },
      data: {
        status: nextStatus,
        ...(mode === 'mark_recovered' ? { recovered_at: new Date() } : {}),
        updated_at: new Date(),
      },
    });

    let emailSent = false;
    let deliveryNote = mode === 'mark_recovered'
      ? 'Cart marked recovered in Revluma ledger.'
      : 'Added to active recovery workflow.';

    if (mode === 'queue_recovery' && cart.customers?.email && cart.customers?.consent_email === true) {
      const { isEmailConfigured, sendMail } = require('../utils/mailer');
      if (isEmailConfigured() && cart.recovery_url) {
        try {
          await sendMail({
            to: cart.customers.email,
            subject: `Your cart at ${cart.stores?.shop_domain || 'our store'} is waiting`,
            text: `Hi ${cart.customers.full_name || 'there'}, complete your checkout here: ${cart.recovery_url}`,
          });
          emailSent = true;
          deliveryNote = 'Recovery email dispatched to opted-in shopper.';
        } catch {
          deliveryNote = 'Cart queued for recovery. Recovery link ready to share manually.';
        }
      } else if (cart.recovery_url) {
        deliveryNote = 'Recovery workflow armed. Direct Shopify checkout link ready to share.';
      }
    } else if (mode === 'queue_recovery' && cart.recovery_url) {
      deliveryNote = 'Shopper email consent not present — direct Shopify recovery checkout link ready.';
    }

    await prisma.audit_logs.create({
      data: {
        organization_id: org.id,
        user_id: req.user.id,
        entity_type: 'abandoned_cart',
        entity_id: cart.id,
        action: mode === 'mark_recovered' ? 'cart_marked_recovered' : 'cart_recovery_triggered',
        context: { status: nextStatus, email_sent: emailSent },
      },
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      data: {
        id: cart.id,
        status: nextStatus,
        queued: mode === 'queue_recovery',
        email_sent: emailSent,
        recovery_url: cart.recovery_url || null,
        message: deliveryNote,
        reason: deliveryNote,
      },
    });
  } catch (error) { next(error); }
};

exports.getWatchdog = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const org = await getUserOrganization(req.user.id, req.user.tenantId);
    if (!org) return res.status(200).json({ success: true, data: { has_store: false } });
    const { getOrganizationWatchdog } = require('../services/watchdogService');
    const data = await getOrganizationWatchdog(org.id);
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};

async function getPrimaryOrgStore(orgId) {
  return prisma.stores.findFirst({
    where: { organization_id: orgId },
    select: { id: true, organization_id: true, shop_domain: true, status: true },
    orderBy: { created_at: 'desc' },
  });
}

exports.probeWatchdogAtc = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    const store = orgId ? await getPrimaryOrgStore(orgId) : null;
    if (!store) return res.status(404).json({ success: false, error: 'No connected Shopify store found.' });

    const {
      runSyntheticStorefrontAtcProbe,
      evaluateStoreWatchdog,
      STATE_SETTINGS_GROUP,
    } = require('../services/watchdogRealtimeService');

    const probe = await runSyntheticStorefrontAtcProbe({ store, db: prisma });
    const existingRow = await prisma.store_settings.findUnique({
      where: { store_id_settings_group: { store_id: store.id, settings_group: STATE_SETTINGS_GROUP } },
    }).catch(() => null);
    const prevState = (existingRow?.settings && typeof existingRow.settings === 'object') ? existingRow.settings : {};
    await prisma.store_settings.upsert({
      where: { store_id_settings_group: { store_id: store.id, settings_group: STATE_SETTINGS_GROUP } },
      create: { store_id: store.id, settings_group: STATE_SETTINGS_GROUP, settings: { ...prevState, last_synthetic_probe: probe } },
      update: { settings: { ...prevState, last_synthetic_probe: probe }, updated_at: new Date() },
    });

    const evaluation = await evaluateStoreWatchdog({ store, db: prisma });
    return res.status(200).json({ success: true, data: { probe, evaluation } });
  } catch (error) { next(error); }
};

exports.evaluateWatchdogNow = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    const store = orgId ? await getPrimaryOrgStore(orgId) : null;
    if (!store) return res.status(404).json({ success: false, error: 'No connected Shopify store found.' });

    const { evaluateStoreWatchdog } = require('../services/watchdogRealtimeService');
    const evaluation = await evaluateStoreWatchdog({ store, db: prisma });
    return res.status(200).json({ success: true, data: evaluation });
  } catch (error) { next(error); }
};

exports.updateWatchdogIncidentStatus = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    const store = orgId ? await getPrimaryOrgStore(orgId) : null;
    if (!store) return res.status(404).json({ success: false, error: 'No connected Shopify store found.' });

    const incidentId = String(req.params.incidentId || '').trim();
    if (!incidentId || incidentId.length > 140) {
      return res.status(400).json({ success: false, error: 'Invalid incident identifier.' });
    }
    const status = String(req.body?.status || '').trim();
    const { updateWatchdogIncidentStatus } = require('../services/watchdogRealtimeService');
    const updated = await updateWatchdogIncidentStatus(store.id, incidentId, status, { db: prisma });

    await prisma.audit_logs.create({
      data: {
        organization_id: orgId,
        user_id: req.user.id,
        entity_type: 'watchdog_incident',
        entity_id: incidentId,
        action: `watchdog_incident_${status}`,
        context: { store_id: store.id, incident_type: updated.type },
      },
    }).catch(() => {});

    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ success: false, error: error.message, error_code: error.code });
    }
    next(error);
  }
};

exports.getWatchdogChannels = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    const store = orgId ? await getPrimaryOrgStore(orgId) : null;
    if (!store) {
      const { maskChannelsForResponse } = require('../services/watchdogAlertDelivery');
      return res.status(200).json({ success: true, data: maskChannelsForResponse(null) });
    }
    const { getStoreWatchdogChannels } = require('../services/watchdogRealtimeService');
    const data = await getStoreWatchdogChannels(store.id, { db: prisma });
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};

exports.updateWatchdogChannels = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    const store = orgId ? await getPrimaryOrgStore(orgId) : null;
    if (!store) return res.status(404).json({ success: false, error: 'No connected Shopify store found.' });

    const { updateStoreWatchdogChannels } = require('../services/watchdogRealtimeService');
    const updated = await updateStoreWatchdogChannels(store.id, req.body, { db: prisma });

    await prisma.audit_logs.create({
      data: {
        organization_id: orgId,
        user_id: req.user.id,
        entity_type: 'watchdog_channels',
        entity_id: store.id,
        action: 'watchdog_channels_updated',
        context: {
          slack_enabled: updated.slack?.enabled,
          email_enabled: updated.email?.enabled,
          webhook_enabled: updated.webhook?.enabled,
          whatsapp_enabled: updated.whatsapp?.enabled,
          severity_threshold: updated.severity_threshold,
        },
      },
    }).catch(() => {});

    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ success: false, error: error.message, error_code: error.code });
    }
    next(error);
  }
};

exports.sendWatchdogTestAlert = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    const store = orgId ? await getPrimaryOrgStore(orgId) : null;
    if (!store) return res.status(404).json({ success: false, error: 'No connected Shopify store found.' });

    const channels = Array.isArray(req.body?.channels) ? req.body.channels.map(String) : null;
    const { sendTestWatchdogAlert } = require('../services/watchdogRealtimeService');
    const result = await sendTestWatchdogAlert({ store, organizationId: orgId, channels, db: prisma });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    if (error?.statusCode) {
      return res.status(error.statusCode).json({ success: false, error: error.message, error_code: error.code });
    }
    next(error);
  }
};

exports.getWatchdogDiscountShield = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { getOrganizationDiscountShield } = require('../services/discountShieldService');
    const data = await getOrganizationDiscountShield(orgId, { liveShopifyScan: false }, { db: prisma });
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};

exports.scanWatchdogDiscountShield = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { getOrganizationDiscountShield } = require('../services/discountShieldService');
    const data = await getOrganizationDiscountShield(orgId, { liveShopifyScan: true }, { db: prisma });
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};

exports.updateWatchdogCogs = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { updateOrganizationCogsConfig } = require('../services/discountShieldService');
    const data = await updateOrganizationCogsConfig(orgId, req.body, { db: prisma });
    if (data?.store?.id) {
      await prisma.audit_logs.create({
        data: {
          organization_id: orgId,
          user_id: req.user.id,
          entity_type: 'discount_shield_cogs',
          entity_id: data.store.id,
          action: 'discount_shield_cogs_updated',
          context: {
            default_cogs_pct: data.cogs_config?.default_cogs_pct ?? null,
            sku_count: Object.keys(data.cogs_config?.sku_costs || {}).length,
          },
        },
      }).catch(() => {});
    }
    return res.status(200).json({ success: true, data });
  } catch (error) {
    if (error?.status) {
      return res.status(error.status).json({ success: false, error: error.message, error_code: error.code });
    }
    next(error);
  }
};

exports.getFirstLeakReceipt = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { getOrganizationFirstLeakReceipt } = require('../services/firstLeakReceiptService');
    const data = await getOrganizationFirstLeakReceipt(orgId, { db: prisma, rebuildIfMissing: true });
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};

exports.getNetProfit = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { getOrganizationNetProfit } = require('../services/netProfitService');
    const data = await getOrganizationNetProfit(orgId, { periodDays: req.query?.period_days }, { db: prisma });
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};

exports.updateNetProfitCosts = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { updateOrganizationNetProfitCosts } = require('../services/netProfitService');
    const data = await updateOrganizationNetProfitCosts(orgId, req.body, { db: prisma });
    if (data?.store?.id) {
      await prisma.audit_logs.create({
        data: {
          organization_id: orgId,
          user_id: req.user.id,
          entity_type: 'net_profit_costs',
          entity_id: data.store.id,
          action: 'net_profit_costs_updated',
          context: {
            shipping_per_order: data.costs_config?.shipping_per_order ?? null,
            payment_fee_pct: data.costs_config?.payment_fee_pct ?? null,
            ad_spend_configured: data.summary?.ad_spend_configured ?? false,
          },
        },
      }).catch(() => {});
    }
    return res.status(200).json({ success: true, data });
  } catch (error) {
    if (error?.status) {
      return res.status(error.status).json({ success: false, error: error.message, error_code: error.code });
    }
    next(error);
  }
};

exports.getShopifyFlow = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { getOrganizationFlowStatus } = require('../services/shopifyFlowService');
    const data = await getOrganizationFlowStatus(orgId, { db: prisma });
    return res.status(200).json({ success: true, data });
  } catch (error) { next(error); }
};

exports.updateShopifyFlow = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { updateOrganizationFlowConfig } = require('../services/shopifyFlowService');
    const data = await updateOrganizationFlowConfig(orgId, req.body, { db: prisma });
    if (data?.store?.id) {
      await prisma.audit_logs.create({
        data: {
          organization_id: orgId,
          user_id: req.user.id,
          entity_type: 'shopify_flow',
          entity_id: data.store.id,
          action: 'shopify_flow_updated',
          context: { enabled: data.config?.enabled, high_value_cart_threshold: data.config?.high_value_cart_threshold },
        },
      }).catch(() => {});
    }
    return res.status(200).json({ success: true, data });
  } catch (error) {
    if (error?.status) {
      return res.status(error.status).json({ success: false, error: error.message, error_code: error.code });
    }
    next(error);
  }
};

exports.sendTestShopifyFlow = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const orgId = req.orgMembership?.organizationId || (await getUserOrganization(req.user.id, req.user.tenantId))?.id;
    if (!orgId) return res.status(400).json({ success: false, error: 'No organization found for account.' });
    const { sendTestFlowTrigger } = require('../services/shopifyFlowService');
    const triggerKey = String(req.body?.trigger_key || 'revenue_leak_detected');
    const result = await sendTestFlowTrigger(orgId, triggerKey, { db: prisma });
    return res.status(200).json({ success: true, data: result });
  } catch (error) {
    if (error?.status) {
      return res.status(error.status).json({ success: false, error: error.message, error_code: error.code });
    }
    next(error);
  }
};

/**
 * GET /api/v1/dashboard/customers
 *
 * The Customers screen used to run a 1500 ms timer and then render a hardcoded
 * zero. This is the real read: the organization's synced customers (Shopify
 * webhook + sync pipeline), newest-value first, with the counts the stat tiles
 * show. Amounts are strings in the store's own currency so the client never
 * re-rounds money.
 */
exports.getCustomers = async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    const org = await getUserOrganization(req.user.id, req.user.tenantId);
    const storeIds = org ? await getOrgStoreIds(org.id) : [];
    if (!storeIds.length) {
      return res.status(200).json({ success: true, data: {
        store_id: null, currency: null,
        stats: { total_customers: 0, active_subscribers: 0 },
        customers: [],
      } });
    }

    const [customers, total, subscribed] = await Promise.all([
      prisma.customers.findMany({
        where: { store_id: { in: storeIds } },
        orderBy: [
          { ltv: 'desc' },
          { orders_count: 'desc' },
          { created_at: 'desc' },
        ],
        take: limit,
        select: {
          id: true, store_id: true, email: true, full_name: true,
          orders_count: true, ltv: true, ltv_currency: true,
          rfm_segment: true, consent_email: true,
        },
      }),
      prisma.customers.count({ where: { store_id: { in: storeIds } } }),
      prisma.customers.count({ where: { store_id: { in: storeIds }, consent_email: true } }),
    ]);

    const currency = await getStoreCurrency(storeIds);
    return res.status(200).json({ success: true, data: {
      store_id: customers[0]?.store_id || storeIds[0],
      currency,
      stats: { total_customers: total, active_subscribers: subscribed },
      customers: customers.map((customer) => ({
        id: customer.id,
        full_name: customer.full_name || customer.email || 'Customer',
        email: customer.email,
        orders_count: Number(customer.orders_count) || 0,
        // ltv is stored per customer; a mixed-currency workspace gets no sign
        // rather than an amount in a currency the customer never paid in.
        ltv: money(customer.ltv, customer.ltv_currency || currency),
        rfm_segment: customer.rfm_segment || null,
        consent_email: customer.consent_email === true,
      })),
    } });
  } catch (error) { next(error); }
};

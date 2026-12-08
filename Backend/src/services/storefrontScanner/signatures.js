'use strict';

/**
 * Known Shopify storefront third-party script & legacy ScriptTag fingerprints.
 * Used strictly to attribute observed <script src> / asyncLoad URLs to exact
 * vendor roles so merchants can spot uninstalled-app leftovers ("ghost scripts")
 * and render-blocking third-party payloads without guesswork.
 */
const APP_SCRIPT_SIGNATURES = [
  // Popups, urgency & legacy ScriptTag orphans
  { match: /(?:^|\.)privy\.(?:io|com)$/i, vendor: 'Privy', category: 'Popups & Email', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)(?:sumo|sumome)\.com$/i, vendor: 'Sumo / BDOW!', category: 'Popups & Bars', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)(?:justuno\.com|jst\.ai)$/i, vendor: 'Justuno', category: 'Popups & Offers', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)optinmonster\.com$/i, vendor: 'OptinMonster', category: 'Popups & Offers', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)(?:fomo\.com|nudgify\.com|hextom\.com)$/i, vendor: 'Social Proof / Bars', category: 'Popups & Urgency', legacyRisk: 'high', isAdPixel: false },

  // Reviews & UGC
  { match: /(?:^|\.)yotpo\.com$/i, vendor: 'Yotpo', category: 'Reviews & UGC', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)stamped\.io$/i, vendor: 'Stamped.io', category: 'Reviews & UGC', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)loox\.(?:io|com)|looxcdn\.com$/i, vendor: 'Loox', category: 'Photo Reviews', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)judge\.me$/i, vendor: 'Judge.me', category: 'Reviews', legacyRisk: 'low', isAdPixel: false },
  { match: /(?:^|\.)okendo\.io$/i, vendor: 'Okendo', category: 'Reviews', legacyRisk: 'low', isAdPixel: false },
  { match: /(?:^|\.)junip\.co$/i, vendor: 'Junip', category: 'Reviews', legacyRisk: 'low', isAdPixel: false },

  // Email, SMS & Retention
  { match: /(?:^|\.)klaviyo\.com$/i, vendor: 'Klaviyo', category: 'Email & SMS', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)attn\.tv$/i, vendor: 'Attentive', category: 'SMS Marketing', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)postscript\.io$/i, vendor: 'Postscript', category: 'SMS Marketing', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)omnisend\.com$/i, vendor: 'Omnisend', category: 'Email & SMS', legacyRisk: 'medium', isAdPixel: false },

  // Support Chat & Helpdesk
  { match: /(?:^|\.)gorgias\.chat$/i, vendor: 'Gorgias', category: 'Live Chat & Support', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)tidio\.co$/i, vendor: 'Tidio', category: 'Live Chat', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)intercom(?:cdn)?\.(?:io|com)$/i, vendor: 'Intercom', category: 'Live Chat', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)driftt\.com$/i, vendor: 'Drift', category: 'Live Chat', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)zendesk\.com|zdassets\.com$/i, vendor: 'Zendesk', category: 'Support Widget', legacyRisk: 'medium', isAdPixel: false },

  // Heatmaps, Session Replay & A/B Flicker
  { match: /d10lpsik1i8c69\.cloudfront\.net$|luckyorange\.com$/i, vendor: 'Lucky Orange', category: 'Heatmaps & Replay', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)hotjar\.com$/i, vendor: 'Hotjar', category: 'Heatmaps & Replay', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)clarity\.ms$/i, vendor: 'Microsoft Clarity', category: 'Heatmaps & Replay', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)optimizely\.com$/i, vendor: 'Optimizely', category: 'A/B Testing', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)visualwebsiteoptimizer\.com$/i, vendor: 'VWO', category: 'A/B Testing', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)convertexperiments\.com$/i, vendor: 'Convert.com', category: 'A/B Testing', legacyRisk: 'medium', isAdPixel: false },

  // Loyalty, Upsells & Subscriptions
  { match: /(?:^|\.)(?:smile\.io|sweettooth\.io)$/i, vendor: 'Smile.io', category: 'Loyalty & Rewards', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)loyaltylion\.net$/i, vendor: 'LoyaltyLion', category: 'Loyalty & Rewards', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)rechargeapps\.com$/i, vendor: 'Recharge', category: 'Subscriptions', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)rebuyengine\.com$/i, vendor: 'Rebuy', category: 'Cart & Upsell', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)(?:boldapps\.net|boldcommerce\.com)$/i, vendor: 'Bold Commerce', category: 'Upsell & Bundles', legacyRisk: 'high', isAdPixel: false },
  { match: /(?:^|\.)zipify\.com$/i, vendor: 'Zipify', category: 'Upsells & Funnels', legacyRisk: 'medium', isAdPixel: false },
  { match: /(?:^|\.)aftership\.com$/i, vendor: 'AfterShip', category: 'Order Tracking', legacyRisk: 'low', isAdPixel: false },

  // Ad Tracking Pixels (flagged separately from app bloat)
  { match: /connect\.facebook\.net$/i, vendor: 'Meta Pixel', category: 'Ad Pixel', legacyRisk: 'low', isAdPixel: true },
  { match: /analytics\.tiktok\.com$/i, vendor: 'TikTok Pixel', category: 'Ad Pixel', legacyRisk: 'low', isAdPixel: true },
  { match: /(?:^|\.)googletagmanager\.com$/i, vendor: 'Google Tag Manager', category: 'Tag Manager', legacyRisk: 'low', isAdPixel: true },
  { match: /(?:^|\.)pinimg\.com$/i, vendor: 'Pinterest Tag', category: 'Ad Pixel', legacyRisk: 'low', isAdPixel: true },
  { match: /(?:^|\.)sc-static\.net$/i, vendor: 'Snap Pixel', category: 'Ad Pixel', legacyRisk: 'low', isAdPixel: true },
];

function matchAppSignature(hostname) {
  const lower = String(hostname || '').toLowerCase();
  for (const sig of APP_SCRIPT_SIGNATURES) {
    if (sig.match.test(lower)) return sig;
  }
  return null;
}

function classifyExternalScripts(scriptRecords = [], asyncLoadUrls = []) {
  const asyncHosts = new Set();
  for (const rawUrl of asyncLoadUrls) {
    try {
      const parsed = new URL(rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl);
      asyncHosts.add(parsed.hostname.toLowerCase());
    } catch { /* ignore invalid asyncLoad entry */ }
  }

  return scriptRecords.map((rec) => {
    const sig = matchAppSignature(rec.host);
    return {
      host: rec.host,
      count: rec.count,
      sample_url: rec.sample_url || null,
      vendor: sig ? sig.vendor : null,
      category: sig ? sig.category : 'Third-party script',
      legacy_risk: sig ? sig.legacyRisk : 'unknown',
      is_ad_pixel: sig ? sig.isAdPixel : false,
      in_async_load: asyncHosts.has(String(rec.host || '').toLowerCase()),
    };
  });
}

module.exports = {
  APP_SCRIPT_SIGNATURES,
  matchAppSignature,
  classifyExternalScripts,
};

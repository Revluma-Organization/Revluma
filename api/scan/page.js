/**
 * Dynamic HTML shell & Open Graph card renderer for shareable storefront leak receipts:
 *   https://getrevluma.com/scan/<id>
 *
 * Fetches summary metadata from the public backend report endpoint with a tight timeout
 * so WhatsApp, X, Slack, and LinkedIn show store-specific scorecards while browsers
 * render the interactive React application (/landing-hero/scan.js) immediately.
 */
const BACKEND_BASE_URL = (process.env.BACKEND_API_URL || 'https://api.getrevluma.com').replace(/\/+$/, '');
const VALID_ID = /^[a-z0-9][a-z0-9-]{2,79}$/;
const FETCH_TIMEOUT_MS = 1800;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonEmbed(data) {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function scanIdFromRequest(req) {
  let raw = req.query?.id;
  if (raw === undefined) {
    const cleanUrl = String(req.url || '').split('?')[0];
    raw = cleanUrl.replace(/^\/scan\/?/, '');
  }
  if (Array.isArray(raw)) raw = raw[0];
  const normalized = String(raw || '').trim().toLowerCase().replace(/^\/+|\/+$/g, '');
  return VALID_ID.test(normalized) ? normalized : null;
}

async function fetchStoredScan(scanId, fetchImpl = fetch) {
  if (!scanId) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const upstream = await fetchImpl(`${BACKEND_BASE_URL}/api/v1/public/store-scan/${encodeURIComponent(scanId)}`, {
      method: 'GET',
      signal: controller.signal,
      headers: { accept: 'application/json' },
    });
    if (!upstream.ok) return null;
    const payload = await upstream.json();
    if (!payload?.success || !payload?.report) return null;
    return payload.report;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function renderScanHtml({ scanId, report }) {
  const domain = report?.store?.domain;
  const score = typeof report?.score === 'number' ? report.score : null;
  const criticalCount = report?.summary?.critical ?? 0;
  const warningCount = report?.summary?.warning ?? 0;

  const pageTitle = domain && score !== null
    ? `${domain} scored ${score}/100 (${criticalCount} critical, ${warningCount} warnings) | Revluma Store Leak Card`
    : 'Free 20-Second Shopify Storefront Leak Scanner | Revluma';

  const pageDesc = domain && score !== null
    ? `Live storefront audit for ${domain}: ${criticalCount} critical leak${criticalCount === 1 ? '' : 's'} and ${warningCount} warning${warningCount === 1 ? '' : 's'} across cart AJAX flow, broken routes, third-party scripts, mobile CWV, and AI discoverability.`
    : 'Scan any Shopify storefront without login or OAuth. Check live cart AJAX and checkout handoff, dead 404 routes, ghost app scripts, mobile speed, and AI shopping readiness.';

  const canonicalUrl = scanId ? `https://getrevluma.com/scan/${scanId}` : 'https://getrevluma.com/scan';
  const preloadScript = report
    ? `<script>window.__REVLUMA_PRELOADED_SCAN__=${safeJsonEmbed(report)};</script>`
    : '';

  return `<!DOCTYPE html>
<html lang="en" data-theme-lock="light">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
  <title>${escapeHtml(pageTitle)}</title>
  <meta name="description" content="${escapeHtml(pageDesc)}">
  <meta name="theme-color" content="#fbfaf8">
  <meta name="referrer" content="strict-origin-when-cross-origin">
  <link rel="icon" href="/assets/images/Revluma-icon.png">
  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Revluma">
  <meta property="og:title" content="${escapeHtml(pageTitle)}">
  <meta property="og:description" content="${escapeHtml(pageDesc)}">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta property="og:image" content="https://getrevluma.com/assets/images/og/scan.jpg?v=1">
  <meta property="og:image:type" content="image/jpeg">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Revluma Store Leak Card showing verified live Add-to-Cart probe, third-party ghost scripts audit, and crawled storefront routes.">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:site" content="@Revluma">
  <meta name="twitter:image" content="https://getrevluma.com/assets/images/og/scan.jpg?v=1">
  <script src="/assets/js/theme.js"></script>
  <style>
    html, body { margin: 0; background: #fbfaf8; color: #0c0a1d; }
    #revluma-scan[data-pending] { min-height: 100vh; }
    #revluma-scan[data-pending] .sc-boot {
      display: flex; align-items: center; gap: 10px; max-width: 1200px; margin: 0 auto; padding: 20px;
      font: 700 17px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    }
    #revluma-scan[data-pending] .sc-boot img { border-radius: 8px; }
  </style>
  ${preloadScript}
  <script type="module" src="/landing-hero/scan.js"></script>
</head>
<body>
  <div id="revluma-scan" data-pending data-scan-id="${escapeHtml(scanId || '')}">
    <div class="sc-boot">
      <img src="/assets/images/Revluma-icon.png" alt="" width="28" height="28">
      Revluma Store Leak Card
    </div>
  </div>
  <script src="/assets/js/domain-moved.js" defer></script>
</body>
</html>`;
}

module.exports = async function scanPageHandler(req, res, { fetchImpl = fetch } = {}) {
  const scanId = scanIdFromRequest(req);
  const report = await fetchStoredScan(scanId, fetchImpl);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader(
    'Cache-Control',
    report ? 'public, s-maxage=120, stale-while-revalidate=600' : 'no-store',
  );
  return res.status(200).send(renderScanHtml({ scanId, report }));
};

module.exports.escapeHtml = escapeHtml;
module.exports.safeJsonEmbed = safeJsonEmbed;
module.exports.scanIdFromRequest = scanIdFromRequest;
module.exports.renderScanHtml = renderScanHtml;

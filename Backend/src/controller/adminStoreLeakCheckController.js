/**
 * Admin-only store leak check (internal prospecting aid). Protected by
 * requireAdminKey at the router. Reads only public storefront data.
 */
'use strict';

const { runStoreLeakCheck } = require('../services/storeLeakCheck');

const WAITLIST_URL = /^https:\/\/(www\.)?getrevluma\.com\/waitlist(\?[A-Za-z0-9=&_-]{0,80})?$/;

function cleanName(value) {
  return String(value || '').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 40);
}

async function checkStore(req, res) {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  const { url, sender_name: senderName, recipient_name: recipientName, waitlist_url: waitlistUrl } = req.body || {};
  try {
    const result = await runStoreLeakCheck(url, {
      senderName: cleanName(senderName) || 'Splendor',
      recipientName: cleanName(recipientName),
      waitlistUrl: WAITLIST_URL.test(String(waitlistUrl || '')) ? waitlistUrl : 'https://getrevluma.com/waitlist',
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    const status = Number(error?.statusCode);
    if (status >= 400 && status < 500) {
      return res.status(status).json({ success: false, error: error.message });
    }
    const code = error?.code === 'TIMEOUT' ? 'store_took_too_long_to_respond' : 'store_check_failed';
    return res.status(502).json({ success: false, error: code, error_code: error?.code || error?.name || 'error' });
  }
}

module.exports = { checkStore };

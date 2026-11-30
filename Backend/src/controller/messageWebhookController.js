const logger = require('../utils/logger');
const {
  normalizeResendEvent,
  verifyResendSignature,
  verifySignature,
  verifySendGridSignature,
  recordMessageEvents,
} = require('../services/messageWebhookService');

function signatureIsValid(provider, rawBody, headers) {
  if (provider === 'sendgrid') {
    return verifySendGridSignature(
      rawBody,
      headers['x-twilio-email-event-webhook-signature'],
      headers['x-twilio-email-event-webhook-timestamp'],
      process.env.SENDGRID_WEBHOOK_VERIFICATION_KEY
    );
  }
  if (provider === 'resend') {
    // Resend delivers through Svix; Standard Webhooks names are accepted too.
    return verifyResendSignature(
      rawBody,
      {
        id: headers['svix-id'] || headers['webhook-id'],
        timestamp: headers['svix-timestamp'] || headers['webhook-timestamp'],
        signature: headers['svix-signature'] || headers['webhook-signature'],
      },
      process.env.RESEND_WEBHOOK_SECRET
    );
  }
  return verifySignature(
    rawBody,
    headers['x-webhook-signature'] || headers['x-provider-signature'],
    process.env.MESSAGE_WEBHOOK_SECRET
  );
}

exports.receive = async (req, res, next) => {
  const provider = req.params.provider;
  const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
  const isSendGrid = provider === 'sendgrid';
  const isResend = provider === 'resend';

  if (!rawBody || !signatureIsValid(provider, rawBody, req.headers)) {
    return res.status(401).json({ success: false, error: 'Invalid webhook signature.' });
  }

  try {
    const parsed = JSON.parse(rawBody.toString('utf8'));
    if (isSendGrid && !Array.isArray(parsed)) {
      return res.status(400).json({ success: false, error: 'SendGrid webhook payload must be an array.' });
    }
    let payloads = Array.isArray(parsed) ? parsed : [parsed];
    if (isResend) {
      if (Array.isArray(parsed)) {
        return res.status(400).json({ success: false, error: 'Resend webhook payload must be an object.' });
      }
      const normalized = normalizeResendEvent(parsed, req.headers['svix-id'] || req.headers['webhook-id']);
      if (!normalized) {
        // Acknowledge events Revluma does not track so Resend stops retrying them.
        logger.info('message_webhook_processed', { provider, count: 0, ignored: true });
        return res.status(200).json({ success: true, data: [{ ignored: true, reason: 'unsupported_event' }] });
      }
      payloads = [normalized];
    }
    const results = await recordMessageEvents({ provider, payloads });
    logger.info('message_webhook_processed', { provider, count: results.length });
    return res.status(200).json({ success: true, data: results });
  } catch (error) {
    logger.error('message_webhook_failed', { provider, error_type: error.code || 'processing_error' });
    return next(error);
  }
};

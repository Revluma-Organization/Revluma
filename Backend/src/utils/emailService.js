const logger = require('./logger');
const { isEmailConfigured, sendMail } = require('./mailer');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function clean(value) {
  const text = String(value ?? '').trim();
  return text || null;
}

function storeHost(url) {
  if (!clean(url)) return null;
  try {
    return new URL(/^https?:\/\//i.test(String(url || '')) ? String(url) : `https://${url}`).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

// What the merchant can count on after asking for early access.
const EARLY_ACCESS_STEPS = [
  '',
  'What happens next:',
  '1. Within 24 hours we set up Revluma for your store and email you a secure link to connect it.',
  '2. You approve the connection in your Shopify admin. It takes about 3 minutes.',
  '3. Rev analyzes your store and shows you where revenue may be slipping.',
  '',
  'Revluma analyzes your store data to surface revenue leaks and only applies store changes you approve. The first 30 days are free.',
];

const ALERT_KINDS = {
  quick: { subject: 'Early access request', intro: 'A store asked for early access.' },
  joined_from_application: { subject: 'Early access request', intro: 'A store asked for early access (from the full application).' },
  full: { subject: 'Early access request, full application', intro: 'A store asked for early access with a full application.' },
  details_added: { subject: 'Early access: details added', intro: 'A store that already asked for early access sent its full application.' },
};

function earlyAccessHtml({ heading, greeting, intro, position, after, button = null }) {
  const steps = [
    'Within 24 hours we set up Revluma for your store and email you a secure link to connect it.',
    'You approve the connection in your Shopify admin. It takes about 3 minutes.',
    'Rev analyzes your store and shows you where revenue may be slipping.',
  ];
  return `
    <!DOCTYPE html>
    <html>
      <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
      <body style="margin:0;padding:32px 12px;background:#fbfaf8;font-family:'Instrument Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#0c0a1d;">
        <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e8e6e1;border-radius:20px;padding:36px 32px;">
          <div style="font-size:18px;font-weight:800;letter-spacing:-0.02em;margin-bottom:28px;">Revluma</div>
          <h1 style="margin:0 0 14px;font-size:24px;line-height:1.2;letter-spacing:-0.02em;">${escapeHtml(heading)}</h1>
          <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#3f3d4e;">${greeting}</p>
          <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#3f3d4e;">${escapeHtml(intro)}</p>
          <p style="margin:0 0 6px;font-size:15px;font-weight:700;">What happens next</p>
          <ol style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:1.6;color:#3f3d4e;">
            ${steps.map((step) => `<li style="margin:0 0 4px;">${escapeHtml(step)}</li>`).join('')}
          </ol>
          <p style="margin:0 0 18px;font-size:15px;line-height:1.6;color:#3f3d4e;">Revluma analyzes your store data to surface revenue leaks and only applies store changes you approve. The first 30 days are free.</p>
          ${position ? `<div style="margin:0 0 18px;padding:14px 16px;border:1px solid #e8e6e1;border-radius:14px;background:#f4f2ee;font-size:14px;color:#3f3d4e;">You are Founding Merchant <strong style="color:#0c0a1d;">#${position}</strong>. We set stores up in the order they arrive.</div>` : ''}
          <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#3f3d4e;">${escapeHtml(after)}</p>
          ${button ? `<p style="margin:0 0 24px;"><a href="${button.href}" style="display:inline-block;padding:12px 20px;border-radius:999px;background:#0c0a1d;color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;">${escapeHtml(button.label)}</a></p>` : ''}
          <p style="margin:0;font-size:15px;line-height:1.6;color:#3f3d4e;">The Revluma Team</p>
          <hr style="border:0;border-top:1px solid #eeece7;margin:28px 0 16px;">
          <p style="margin:0;font-size:12.5px;line-height:1.5;color:#6b6977;">Questions? Reply to this email. We only use your answers to set up Revluma for your store and shape what we build.</p>
        </div>
      </body>
    </html>
  `;
}

const emailService = {
  // Confirmation for a submitted Founding Merchants application. Early access
  // is set up by hand (a store-specific Shopify app with read scopes only, see
  // deploy/shopify-pilot-store.md), so the email promises exactly that: a
  // connect link within 24 hours and 30 days free. No price, no results.
  async sendWelcomeEmail(recipientEmail, userData) {
    try {
      const position = Number.isInteger(userData.waitlist_position) && userData.waitlist_position > 0 ? userData.waitlist_position : null;
      const msg = {
        to: recipientEmail,
        subject: 'Your Revluma early access: we are setting up your store',
        text: [
          `Hi ${userData.full_name},`,
          '',
          'Thanks for applying to the Revluma Founding Merchants program. Your application is in.',
          ...EARLY_ACCESS_STEPS,
          position ? `You are Founding Merchant #${position}. We set stores up in the order they arrive.` : '',
          '',
          'Thanks for the detail you gave us: your first report starts with what you told us.',
          '',
          'Questions? Just reply to this email.',
          '',
          'The Revluma Team',
        ].filter((line) => line !== '').join('\n'),
        html: earlyAccessHtml({
          heading: 'We are setting up your store',
          greeting: `Hi <strong>${escapeHtml(userData.full_name)}</strong>,`,
          intro: 'Thanks for applying to the Revluma Founding Merchants program. Your application is in.',
          position,
          after: 'Thanks for the detail you gave us: your first report starts with what you told us.',
        }),
      };

      await sendMail(msg, { kind: 'welcome' });
      logger.info('welcome_email_sent');
      return true;
    } catch (error) {
      logger.error('welcome_email_failed', {
        error_type: error?.code || error?.name || 'email_provider_error',
      });
      throw error;
    }
  },

  // Confirmation for an early access request (email and store only). Same
  // promise as above; the full application stays optional.
  async sendWaitlistJoinedEmail(recipientEmail, { waitlist_position }) {
    const position = Number.isInteger(waitlist_position) && waitlist_position > 0 ? waitlist_position : null;
    const link = 'https://getrevluma.com/scan';
    const msg = {
      to: recipientEmail,
      subject: 'Your Revluma early access: we are setting up your store',
      text: [
        'Hi there,',
        '',
        'Thanks for requesting early access to Revluma.',
        ...EARLY_ACCESS_STEPS,
        ...(position ? [`You are Founding Merchant #${position}. We set stores up in the order they arrive.`] : []),
        '',
        `Want to preview your storefront leaks right now? Run a free 20-second scan here: ${link}`,
        '',
        'Questions? Just reply to this email.',
        '',
        'The Revluma Team',
      ].join('\n'),
      html: earlyAccessHtml({
        heading: 'We are setting up your store',
        greeting: 'Hi there,',
        intro: 'Thanks for requesting early access to Revluma.',
        position,
        after: 'Want to preview your storefront leaks right now? Run a free 20-second scan while we prepare your account.',
        button: { href: link, label: 'Scan your storefront' },
      }),
    };
    await sendMail(msg, { kind: 'waitlist_joined' });
    logger.info('waitlist_joined_email_sent');
    return true;
  },

  // Internal alert to the team: a store asked for early access and is waiting
  // for its personal setup (24-hour promise). Never sent to the merchant.
  // Merchant-supplied values are escaped; nothing secret is included.
  async sendEarlyAccessAlert(request) {
    const to = clean(process.env.EARLY_ACCESS_ALERT_EMAIL) || 'hello@getrevluma.com';
    const host = storeHost(request.store_url);
    const label = ALERT_KINDS[request.kind] || ALERT_KINDS.quick;
    const rows = [
      ['Email', request.work_email],
      ['Store', host || request.store_url || 'not given'],
      ['Name', request.full_name || null],
      ['Founding no.', request.position ? `#${request.position}` : null],
      ['Came from', request.source || 'direct'],
      ['Referred', request.referred ? 'yes' : null],
      ['Orders / month', request.monthly_orders || null],
    ].filter(([, value]) => value);
    const steps = [
      host ? `Find the myshopify address: https://${host}/meta.json ("myshopify_domain").` : 'Find the store\'s myshopify address.',
      'Create its pilot app and install link: deploy/shopify-pilot-store.md (steps 1 to 6).',
      'Add the app to Revluma (admin API, no redeploy), then email the merchant the link within 24 hours of this alert.',
    ];
    const msg = {
      to,
      subject: `${label.subject}: ${host || request.work_email}`,
      text: [
        label.intro,
        '',
        ...rows.map(([key, value]) => `${key}: ${value}`),
        '',
        'Next:',
        ...steps.map((step, index) => `${index + 1}. ${step}`),
      ].join('\n'),
      html: `
        <!DOCTYPE html>
        <html>
          <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
          <body style="margin:0;padding:24px 12px;background:#fbfaf8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#0c0a1d;">
            <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e8e6e1;border-radius:16px;padding:28px 26px;">
              <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#1f06ac;">Early access</p>
              <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3;">${escapeHtml(label.intro)}</h1>
              <table role="presentation" style="width:100%;border-collapse:collapse;font-size:14px;margin:0 0 18px;">
                ${rows.map(([key, value]) => `<tr><td style="padding:7px 0;color:#6b6977;width:130px;vertical-align:top;">${escapeHtml(key)}</td><td style="padding:7px 0;font-weight:600;word-break:break-all;">${escapeHtml(value)}</td></tr>`).join('')}
              </table>
              <p style="margin:0 0 8px;font-size:14px;font-weight:700;">Next</p>
              <ol style="margin:0;padding-left:20px;font-size:14px;line-height:1.6;color:#3f3d4e;">
                ${steps.map((step) => `<li>${escapeHtml(step)}</li>`).join('')}
              </ol>
            </div>
          </body>
        </html>
      `,
    };
    await sendMail(msg, { kind: 'early_access_alert' });
    logger.info('early_access_alert_sent', { kind: request.kind || 'quick' });
    return true;
  },

  // One-time code to continue a Founding Merchants application on another
  // device. The code is never logged.
  async sendWaitlistResumeCode(recipientEmail, { full_name, code }) {
    const msg = {
      to: recipientEmail,
      subject: `${code} is your code to continue your Revluma application`,
      text: `Hi ${full_name || 'there'},\n\nUse this code to continue your Revluma Founding Merchants application: ${code}\n\nIt expires in 15 minutes and works once. If you did not ask for it, you can ignore this email.\n\nThe Revluma Team`,
      html: `
        <!DOCTYPE html>
        <html>
          <head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
          <body style="margin:0;padding:32px 12px;background:#fbfaf8;font-family:'Instrument Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;color:#0c0a1d;">
            <div style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e8e6e1;border-radius:20px;padding:36px 32px;">
              <div style="font-size:18px;font-weight:800;letter-spacing:-0.02em;margin-bottom:28px;">Revluma</div>
              <p style="margin:0 0 14px;font-size:15px;line-height:1.6;color:#3f3d4e;">Hi <strong>${escapeHtml(full_name || 'there')}</strong>, use this code to continue your Founding Merchants application:</p>
              <div style="margin:22px 0;padding:16px 0;border-radius:14px;background:#eeebff;color:#1f06ac;font-size:30px;font-weight:700;letter-spacing:8px;text-align:center;">${escapeHtml(code)}</div>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#5e5c6b;">It expires in 15 minutes and works once. If you did not ask for it, you can ignore this email.</p>
              <p style="margin:0;font-size:15px;line-height:1.6;color:#3f3d4e;">The Revluma Team</p>
            </div>
          </body>
        </html>
      `,
    };
    await sendMail(msg, { kind: 'waitlist_resume_code' });
    logger.info('waitlist_resume_code_sent');
    return true;
  },

  async sendVerificationEmail(recipientEmail, userName, verificationCode) {
    if (!isEmailConfigured()) {
      logger.error('verification_email_not_configured', {
        resend_configured: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
        sendgrid_configured: Boolean(process.env.SENDGRID_API_KEY && process.env.SENDGRID_FROM_EMAIL),
      });
      return { success: false, message: 'Verification email service is not configured.' };
    }

    try {
      const msg = {
        to: recipientEmail,
        subject: 'Verify Your Email Address',
        html: `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="UTF-8" />
            <style>
              body { font-family: Arial, Helvetica, sans-serif; background-color: #f4f4f4; margin: 0; padding: 40px 0; }
              .container { max-width: 600px; margin: auto; background: #ffffff; border-radius: 8px; padding: 40px; box-shadow: 0 2px 8px rgba(0,0,0,0.08); }
              h1 { color: #111827; text-align: center; }
              p { color: #4b5563; font-size: 16px; line-height: 1.6; }
              .code { margin: 30px auto; width: fit-content; background: #EEF2FF; color: #4338CA; font-size: 32px; font-weight: bold; letter-spacing: 8px; padding: 18px 32px; border-radius: 8px; }
              .footer { margin-top: 35px; font-size: 13px; color: #6b7280; }
            </style>
          </head>
          <body>
            <div class="container">
              <h1>Verify Your Email</h1>
              <p>Hello ${escapeHtml(userName)},</p>
              <p>Thank you for signing up for <strong>Revluma</strong>. Please use the verification code below to complete your registration.</p>
              <div class="code">${verificationCode}</div>
              <p>This verification code will expire in <strong>10 minutes</strong>.</p>
              <p>If you didn't create this account, you can safely ignore this email.</p>
              <div class="footer"><p>Thanks,</p><p><strong>The Revluma Team</strong></p></div>
            </div>
          </body>
          </html>
        `,
      };

      const providerResponse = await sendMail(msg, { kind: 'verification' });
      logger.info('verification_email_accepted_by_provider', {
        provider: providerResponse.provider,
        provider_status: providerResponse.statusCode || null,
      });
      return { success: true, message: 'Verification email accepted by provider.' };
    } catch (error) {
      logger.error('verification_email_failed', {
        error_type: error?.code || error?.name || 'email_provider_error',
        provider_status: error?.response?.statusCode || null,
      });
      return { success: false, message: 'Verification email could not be sent.' };
    }
  },


  async sendPasswordResetEmail(recipientEmail, userName, verificationCode) {
    try {
      const msg = {
        to: recipientEmail,
        subject: 'Reset Your Revluma Password',
        html: `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="UTF-8" />
            <style>
              body {
                font-family: Arial, Helvetica, sans-serif;
                background-color: #f4f4f4;
                margin: 0;
                padding: 40px 0;
              }
              .container {
                max-width: 600px;
                margin: auto;
                background: #ffffff;
                border-radius: 8px;
                padding: 40px;
                box-shadow: 0 2px 8px rgba(0,0,0,0.08);
              }
              h1 { color: #111827; text-align: center; }
              p { color: #4b5563; font-size: 16px; line-height: 1.6; }
              .code {
                margin: 30px auto;
                width: fit-content;
                background: #EEF2FF;
                color: #4338CA;
                font-size: 32px;
                font-weight: bold;
                letter-spacing: 8px;
                padding: 18px 32px;
                border-radius: 8px;
              }
              .warning {
                background: #FEF3C7;
                border: 1px solid #F59E0B;
                color: #92400E;
                padding: 12px 16px;
                border-radius: 6px;
                font-size: 14px;
                margin: 20px 0;
              }
              .footer { margin-top: 35px; font-size: 13px; color: #6b7280; }
            </style>
          </head>
          <body>
            <div class="container">
              <h1>Reset Your Password</h1>
              <p>Hi ${escapeHtml(userName)},</p>
              <p>We received a request to reset the password for your Revluma account.</p>
              <div class="code">${verificationCode}</div>
              <p>This code will expire in <strong>10 minutes</strong>.</p>
              <div class="warning">
                If you didn't request this password reset, you can safely ignore this email.
                Your password will not be changed unless you use this code.
              </div>
              <div class="footer">
                <p>Thanks,</p>
                <p><strong>The Revluma Team</strong></p>
              </div>
            </div>
          </body>
          </html>
        `,
      };
      await sendMail(msg, { kind: 'password_reset' });
      return true;
    } catch (error) {
      logger.error('password_reset_email_failed', {
        error_type: error?.code || error?.name || 'email_provider_error',
      });
      throw new Error('Failed to send password reset email.');
    }
  },

  async sendPasswordChangedEmail(recipientEmail, userName) {
    try {
      const msg = {
        to: recipientEmail,
        subject: 'Your Revluma Password Was Changed',
        html: `
          <!DOCTYPE html>
          <html>
          <head>
            <meta charset="UTF-8" />
            <style>
              body {
                font-family: Arial, Helvetica, sans-serif;
                background-color: #f4f4f4;
                margin: 0;
                padding: 40px 0;
              }
              .container {
                max-width: 600px;
                margin: auto;
                background: #ffffff;
                border-radius: 8px;
                padding: 40px;
                box-shadow: 0 2px 8px rgba(0,0,0,0.08);
              }
              h1 { color: #111827; text-align: center; }
              p { color: #4b5563; font-size: 16px; line-height: 1.6; }
              .notice {
                background: #DBEAFE;
                border: 1px solid #3B82F6;
                color: #1E40AF;
                padding: 12px 16px;
                border-radius: 6px;
                font-size: 14px;
                margin: 20px 0;
              }
              .footer { margin-top: 35px; font-size: 13px; color: #6b7280; }
            </style>
          </head>
          <body>
            <div class="container">
              <h1>Password Changed</h1>
              <p>Hi ${escapeHtml(userName)},</p>
              <p>Your Revluma account password was just changed.</p>
              <div class="notice">
                If you did not make this change, contact us immediately at hello@getrevluma.com.
                All other sessions have been signed out for your security.
              </div>
              <div class="footer">
                <p>Thanks,</p>
                <p><strong>The Revluma Team</strong></p>
              </div>
            </div>
          </body>
          </html>
        `,
      };
      await sendMail(msg, { kind: 'password_changed' });
      return true;
    } catch (error) {
      logger.error('password_changed_email_failed', {
        error_type: error?.code || error?.name || 'email_provider_error',
      });
      // Non-critical — don't throw, just log
      return false;
    }
  },

  async sendWaitlistNotification(recipientEmail, subject, message) {
    try {
      const msg = {
        to: recipientEmail,
        subject: subject,
        html: `
          <!DOCTYPE html>
          <html>
            <head>
              <meta charset="UTF-8">
              <style>
                body {
                  font-family: 'Satoshi', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
                  line-height: 1.6;
                  color: #333;
                }
                .container {
                  max-width: 600px;
                  margin: 0 auto;
                  padding: 40px;
                }
                .logo {
                  font-size: 24px;
                  font-weight: 800;
                  margin-bottom: 30px;
                }
                .content {
                  font-size: 15px;
                  color: #555;
                  line-height: 1.8;
                }
              </style>
            </head>
            <body>
              <div class="container">
                <div class="logo">Revluma</div>
                <div class="content">${message}</div>
                <br>
                <p>Best regards,<br><strong>The Revluma Team</strong></p>
              </div>
            </body>
          </html>
        `,
      };

      await sendMail(msg, { kind: 'waitlist_notification' });
      logger.info('notification_email_sent');
      return true;
    } catch (error) {
      logger.error('notification_email_failed', {
        error_type: error?.code || error?.name || 'email_provider_error',
      });
      throw error;
    }
  },
};

// ─── Security emails ──────────────────────────────────────────────────────────
// Table layout with inline styles so it renders the same in Gmail, Outlook and
// Apple Mail. Every value is escaped. Copy names the exact action a button
// takes (never "Verify your account"), which is what separates a real alert
// from a phishing copy.

const METHOD_LABELS = { password: 'Email and password', google: 'Google', apple: 'Apple' };

function formatAlertTime(date) {
  const value = date instanceof Date ? date : new Date(date || Date.now());
  try {
    return new Intl.DateTimeFormat('en-GB', {
      weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
    }).format(value);
  } catch {
    return value.toUTCString();
  }
}

function safeUrl(url) {
  return typeof url === 'string' && /^https:\/\//i.test(url) ? url : (typeof url === 'string' && /^http:\/\/localhost/i.test(url) ? url : null);
}

function securityEmailHtml({ preheader, heading, greeting, intro, rows = [], primary = null, secondary = null, notice = null, closing = null }) {
  const detailRows = rows
    .filter((row) => row && row.value)
    .map((row) => `
      <tr>
        <td style="padding:10px 0;border-top:1px solid #ECEBF5;font-size:13px;color:#6B6A80;width:38%;vertical-align:top;">${escapeHtml(row.label)}</td>
        <td style="padding:10px 0;border-top:1px solid #ECEBF5;font-size:14px;color:#14131F;font-weight:600;vertical-align:top;">${escapeHtml(row.value)}</td>
      </tr>`).join('');
  const primaryUrl = primary ? safeUrl(primary.url) : null;
  const secondaryUrl = secondary ? safeUrl(secondary.url) : null;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="color-scheme" content="light only" />
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background:#F4F3FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<span style="display:none!important;visibility:hidden;opacity:0;height:0;width:0;overflow:hidden;">${escapeHtml(preheader || '')}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F3FA;padding:32px 12px;">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
      <tr><td style="padding:0 4px 18px;font-size:20px;font-weight:800;letter-spacing:-0.02em;color:#14131F;">Revluma</td></tr>
      <tr><td style="background:#FFFFFF;border:1px solid #E6E4F2;border-radius:16px;padding:32px 28px;">
        <h1 style="margin:0 0 16px;font-size:21px;line-height:28px;letter-spacing:-0.01em;color:#14131F;">${escapeHtml(heading)}</h1>
        <p style="margin:0 0 12px;font-size:15px;line-height:23px;color:#3D3C52;">${escapeHtml(greeting)}</p>
        <p style="margin:0 0 20px;font-size:15px;line-height:23px;color:#3D3C52;">${escapeHtml(intro)}</p>
        ${detailRows ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;border-bottom:1px solid #ECEBF5;">${detailRows}</table>` : ''}
        ${notice ? `<p style="margin:0 0 20px;font-size:14px;line-height:22px;color:#3D3C52;">${escapeHtml(notice)}</p>` : ''}
        ${primaryUrl ? `
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 14px;"><tr><td style="border-radius:10px;background:#4438E8;">
          <a href="${escapeHtml(primaryUrl)}" style="display:inline-block;padding:13px 22px;font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px;">${escapeHtml(primary.label)}</a>
        </td></tr></table>` : ''}
        ${secondaryUrl ? `<p style="margin:0 0 4px;font-size:14px;line-height:22px;"><a href="${escapeHtml(secondaryUrl)}" style="color:#372CD1;font-weight:600;text-decoration:underline;">${escapeHtml(secondary.label)}</a></p>` : ''}
        ${closing ? `<p style="margin:20px 0 0;font-size:14px;line-height:22px;color:#3D3C52;">${escapeHtml(closing)}</p>` : ''}
      </td></tr>
      <tr><td style="padding:18px 6px 0;font-size:12px;line-height:19px;color:#77768C;">
        This is an automatic security message about your Revluma account. Revluma will never ask for your password, sign-in codes or payment details by email. If something looks wrong, open Revluma yourself from a bookmark or by typing its address, rather than using a link.
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function securityEmailText({ heading, greeting, intro, rows = [], primary = null, secondary = null, notice = null, closing = null }) {
  return [
    heading, '', greeting, '', intro, '',
    ...rows.filter((row) => row && row.value).map((row) => `${row.label}: ${row.value}`),
    '',
    notice || null,
    primary && safeUrl(primary.url) ? `${primary.label}: ${primary.url}` : null,
    secondary && safeUrl(secondary.url) ? `${secondary.label}: ${secondary.url}` : null,
    closing || null,
    '',
    'Revluma will never ask for your password, sign-in codes or payment details by email.',
  ].filter((line) => line !== null).join('\n');
}

async function sendSecurityEmail(kind, to, subject, content) {
  if (!isEmailConfigured()) {
    logger.warn('security_email_not_configured', { kind });
    return false;
  }
  try {
    await sendMail({
      to,
      subject,
      text: securityEmailText(content),
      html: securityEmailHtml(content),
      // Security mail is transactional: never click-tracked (rewritten links
      // look like phishing and would break the single-use token).
      trackingSettings: { clickTracking: { enable: false, enableText: false }, openTracking: { enable: false } },
    }, { kind });
    logger.info('security_email_sent', { kind });
    return true;
  } catch (error) {
    logger.error('security_email_failed', {
      kind,
      error_type: error?.code || error?.name || 'email_provider_error',
      provider_status: error?.response?.statusCode || null,
    });
    return false;
  }
}

const securityEmails = {
  /** New sign-in from a device this account has not used before. */
  async sendNewSignInAlert(recipientEmail, alert) {
    const firstName = String(alert.name || '').trim().split(/\s+/)[0] || 'there';
    const where = alert.location ? ` in ${alert.location}` : '';
    const content = {
      preheader: `${alert.device}${where}. If this wasn't you, secure your account.`,
      heading: 'New sign-in to your Revluma account',
      greeting: `Hi ${firstName},`,
      intro: `Your Revluma account was just signed in to from a device it has not used before.`,
      rows: [
        { label: 'When', value: formatAlertTime(alert.time) },
        { label: 'Device', value: alert.device },
        { label: 'Approximate location', value: alert.location || 'Unknown' },
        { label: 'IP address', value: alert.ip || 'Unknown' },
        { label: 'Signed in with', value: METHOD_LABELS[alert.method] || 'Email and password' },
      ],
      notice: "If this was you, you don't need to do anything. If it wasn't, use the button below: it signs every device out of your account straight away, then helps you choose a new password.",
      primary: { label: "This wasn't me, secure my account", url: alert.secureUrl },
      secondary: { label: 'Review your active sessions', url: alert.sessionsUrl },
      closing: 'The secure-account link works once and expires in 7 days.',
    };
    return sendSecurityEmail('new_sign_in', recipientEmail, `New sign-in from ${alert.device}${where}`, content);
  },

  /** Confirmation after "This wasn't me". */
  async sendAccountSecuredEmail(recipientEmail, { name, count, resetUrl }) {
    const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';
    const content = {
      preheader: 'Every device was signed out. Choose a new password next.',
      heading: 'Your account has been secured',
      greeting: `Hi ${firstName},`,
      intro: `As you asked, we signed every device out of your Revluma account${Number.isFinite(count) ? ` (${count} ${count === 1 ? 'session' : 'sessions'})` : ''} and removed 2-step verification trust from remembered devices.`,
      notice: 'Next, choose a new password that you do not use anywhere else, and turn on 2-step verification under Settings, Profile.',
      primary: resetUrl ? { label: 'Choose a new password', url: resetUrl } : null,
      closing: "If you didn't ask for this, someone may have access to your email. Secure your email account first, then reset your Revluma password.",
    };
    return sendSecurityEmail('account_secured', recipientEmail, 'Your Revluma account has been secured', content);
  },

  /** 2-step verification turned on or off. */
  async sendSecurityChangeEmail(recipientEmail, { name, change, device, ip }) {
    const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';
    const enabled = change === 'two_factor_enabled';
    const content = {
      preheader: enabled ? '2-step verification is now on.' : '2-step verification was turned off.',
      heading: enabled ? '2-step verification is on' : '2-step verification was turned off',
      greeting: `Hi ${firstName},`,
      intro: enabled
        ? 'Signing in to Revluma now needs a code from your authenticator app as well as your sign-in method.'
        : 'Signing in to Revluma no longer needs a code from your authenticator app.',
      rows: [
        { label: 'When', value: formatAlertTime(new Date()) },
        { label: 'Device', value: device },
        { label: 'IP address', value: ip },
      ],
      notice: enabled ? null : "If you didn't do this, reset your password now and turn 2-step verification back on.",
    };
    return sendSecurityEmail(change, recipientEmail, content.heading, content);
  },
};

Object.assign(emailService, securityEmails);

module.exports = emailService;

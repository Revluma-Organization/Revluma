// Early access emails: what merchants are promised, and the internal alert
// that tells the team a store is waiting for its personal setup.
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');

function withResend(t) {
  const saved = { ...process.env };
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.EMAIL_FROM = 'Revluma <hello@getrevluma.com>';
  const sent = [];
  const originalPost = axios.post;
  axios.post = async (url, body) => { sent.push(body); return { status: 200, data: { id: `id-${sent.length}` } }; };
  t.after(() => {
    axios.post = originalPost;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  return sent;
}

test('merchant confirmations promise the 24-hour setup and 30 free days, nothing more', async (t) => {
  const sent = withResend(t);
  const emailService = require('../emailService');
  await emailService.sendWaitlistJoinedEmail('amina@kano.test', { waitlist_position: 7 });
  await emailService.sendWelcomeEmail('ada@ada.test', { full_name: 'Ada <b>Obi</b>', waitlist_position: 3 });

  assert.equal(sent.length, 2);
  for (const body of sent) {
    assert.equal(body.subject, 'Your Revluma early access: we are setting up your store');
    for (const part of [body.text, body.html]) {
      assert.match(part, /Within 24 hours we set up Revluma for your store/);
      assert.match(part, /30 days are free/);
      assert.match(part, /only applies store changes you approve/);
      assert.doesNotMatch(part, /waitlist position|guarantee|\$\d/i, 'no queue language and no price');
      assert.doesNotMatch(part, /\u2014/, 'no em dashes');
    }
  }
  assert.match(sent[0].text, /Founding Merchant #7/);
  assert.match(sent[0].text, /https:\/\/getrevluma\.com\/scan/);
  assert.doesNotMatch(sent[0].text, /getrevluma\.com\/waitlist/);
  assert.match(sent[1].html, /Ada &lt;b&gt;Obi&lt;\/b&gt;/, 'names are escaped');
  assert.doesNotMatch(sent[1].html, /<b>Obi<\/b>/);
});

test('the team alert goes to the team inbox with escaped merchant values and next steps', async (t) => {
  const sent = withResend(t);
  delete process.env.EARLY_ACCESS_ALERT_EMAIL;
  const emailService = require('../emailService');
  await emailService.sendEarlyAccessAlert({
    kind: 'quick',
    work_email: 'amina@kano.test',
    store_url: 'https://KanoThreads.com/collections/all',
    full_name: '',
    position: 7,
    source: 'x',
    referred: true,
    monthly_orders: '101_500',
  });
  assert.equal(sent.length, 1);
  const [mail] = sent;
  assert.deepEqual(mail.to, ['hello@getrevluma.com']);
  assert.equal(mail.subject, 'Early access request: kanothreads.com');
  assert.match(mail.text, /Email: amina@kano\.test/);
  assert.match(mail.text, /Store: kanothreads\.com/);
  assert.match(mail.text, /Founding no\.: #7/);
  assert.match(mail.text, /https:\/\/kanothreads\.com\/meta\.json/);
  assert.match(mail.text, /deploy\/shopify-pilot-store\.md/);
  assert.doesNotMatch(mail.text, /Name:/, 'empty values are left out');

  process.env.EARLY_ACCESS_ALERT_EMAIL = 'ops@getrevluma.com';
  await emailService.sendEarlyAccessAlert({ kind: 'details_added', work_email: 'x"><script>@evil.test', store_url: null, full_name: '<img src=x>' });
  const second = sent[1];
  assert.deepEqual(second.to, ['ops@getrevluma.com']);
  assert.equal(second.subject, 'Early access: details added: x"><script>@evil.test');
  assert.doesNotMatch(second.html, /<script>|<img src=x>/, 'merchant values are escaped in HTML');
  assert.match(second.html, /&lt;img src=x&gt;/);
});

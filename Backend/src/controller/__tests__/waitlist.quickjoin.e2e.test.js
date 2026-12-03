// End-to-end contract for the waitlist quick join (POST /application/join)
// and ?src= link tagging: real proxy -> real Express routes and controllers ->
// in-memory database with the production unique keys and CHECK constraints.
const assert = require('node:assert/strict');
const { startWaitlistHarness, createClient } = require('./helpers/waitlistHarness');

const STEP1 = {
  full_name: 'Ada Obi',
  work_email: 'ada@adathreads.com',
  store_name: 'Ada Threads',
  store_url: 'ada-threads.myshopify.com',
  phone: '',
  store_age: '1_3y',
  monthly_orders: '101_500',
};
const STEP2 = { challenges: ['browse_no_purchase'], problem_discovery: 'tools_spreadsheets' };
const STEP3 = { price_willingness: 'usd_49', capabilities: ['revenue_leaks'], founding_interest: 'yes' };

const key = () => require('node:crypto').randomUUID();

(async () => {
  const h = await startWaitlistHarness();
  const rowFor = (email) => h.fake.rows.find((row) => row.work_email === email);
  const emailsTo = (email) => h.emails.filter((mail) => mail.to === email);
  try {
    // ── 1: two answers put a store on the list, with a place and a session ──
    let referral;
    {
      const browser = createClient(h.siteUrl);
      const joined = await browser.call('POST', 'join', { work_email: ' Ada@AdaThreads.com ', store_url: 'ada-threads', source: 'Email', hp_field: '' }, { 'Idempotency-Key': key() });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      const app = joined.body.data.application;
      assert.equal(app.status, 'joined');
      assert.equal(app.queue_position, 1);
      assert.match(app.referral_code, /^RV-[A-Z0-9]{8}$/);
      assert.equal(app.current_step, 1, 'the full application starts at step 1');
      assert.equal(app.answers.work_email, 'ada@adathreads.com');
      assert.equal(app.answers.store_url, 'https://ada-threads.myshopify.com');
      assert.equal(app.answers.full_name, '');
      assert.equal('source' in app, false, 'the source tag is internal');
      assert.equal('id' in app, false);
      referral = app.referral_code;

      const row = rowFor('ada@adathreads.com');
      assert.equal(row.source, 'email', 'source is stored lower case');
      assert.ok(row.joined_at instanceof Date);
      assert.equal(row.submitted_at, null);
      assert.ok(browser.jar.get('rv_wl_session'), 'session cookie for the optional full application');
      assert.deepEqual(emailsTo('ada@adathreads.com').map((mail) => mail.kind), ['joined']);
      assert.deepEqual(emailsTo('ada@adathreads.com')[0].data, { waitlist_position: 1 });
      // The team is alerted to set the store up (24-hour promise).
      const alerts = h.alerts.filter((alert) => alert.work_email === 'ada@adathreads.com');
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0].kind, 'quick');
      assert.equal(alerts[0].store_url, 'https://ada-threads.myshopify.com');
      assert.equal(alerts[0].position, 1);
      assert.equal(alerts[0].source, 'email');

      // The session resumes as joined, and status reports the place.
      const resumed = await browser.call('GET', 'resume');
      assert.equal(resumed.body.data.application.status, 'joined');
      const status = await browser.call('GET', 'status');
      assert.equal(status.body.data.queue_position, 1);

      // Joining again from the same browser changes nothing and sends nothing.
      const again = await browser.call('POST', 'join', { work_email: 'ada@adathreads.com', store_url: 'ada-threads' }, { 'Idempotency-Key': key() });
      assert.equal(again.status, 200);
      assert.equal(again.body.data.application.queue_position, 1);
      assert.equal(emailsTo('ada@adathreads.com').length, 1);

      // ── 2: the full application is optional and keeps the same place ─────
      const s1 = await browser.call('POST', 'start', STEP1, { 'Idempotency-Key': key() });
      assert.equal(s1.status, 200, JSON.stringify(s1.body));
      assert.equal(s1.body.data.application.status, 'joined');
      assert.equal(s1.body.data.application.current_step, 2);
      assert.equal((await browser.call('PUT', 'steps/2', STEP2)).status, 200);
      assert.equal((await browser.call('PUT', 'steps/3', STEP3)).status, 200);
      const submitted = await browser.call('POST', 'submit', {});
      assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
      const done = submitted.body.data.application;
      assert.equal(done.status, 'submitted');
      assert.equal(done.queue_position, 1, 'a quick joiner keeps the place they had');
      assert.equal(done.referral_code, referral, 'and the same share link');
      assert.equal(rowFor('ada@adathreads.com').full_name, 'Ada Obi');
      assert.equal(rowFor('ada@adathreads.com').source, 'email', 'the source survives the full application');
      assert.deepEqual(emailsTo('ada@adathreads.com').map((mail) => mail.kind), ['joined', 'welcome']);
      assert.deepEqual(
        h.alerts.filter((alert) => alert.work_email === 'ada@adathreads.com').map((alert) => alert.kind),
        ['quick', 'details_added'],
        'one alert for the request, one when the full application arrives',
      );
      // Submitted rows are no longer editable through join or steps.
      assert.equal((await browser.call('PUT', 'steps/2', STEP2)).body.code, 'ALREADY_SUBMITTED');
      assert.equal((await browser.call('POST', 'join', {})).body.data.application.status, 'submitted');
    }

    // ── 3: referral credit happens once, at the join ─────────────────────────
    {
      const browser = createClient(h.siteUrl);
      const joined = await browser.call('POST', 'join', { work_email: 'bo@bostore.com', store_url: 'https://www.bostore.com/collections', referral_code: referral.toLowerCase(), source: 'x' }, { 'Idempotency-Key': key() });
      assert.equal(joined.status, 201);
      assert.equal(joined.body.data.application.referred, true);
      assert.equal(joined.body.data.application.queue_position, 2);
      assert.equal(joined.body.data.application.answers.store_url, 'https://bostore.com');
      assert.equal(rowFor('ada@adathreads.com').referral_count, 1);
      await browser.call('POST', 'start', { ...STEP1, work_email: 'bo@bostore.com', store_url: 'bostore.com' });
      await browser.call('PUT', 'steps/2', STEP2);
      await browser.call('PUT', 'steps/3', STEP3);
      assert.equal((await browser.call('POST', 'submit', {})).body.data.application.queue_position, 2);
      assert.equal(rowFor('ada@adathreads.com').referral_count, 1, 'not credited a second time on submit');
    }

    // ── 4: validation, bad tags, duplicates and the honeypot ─────────────────
    {
      const browser = createClient(h.siteUrl);
      const bad = await browser.call('POST', 'join', { work_email: 'nope', store_url: 'not a store' });
      assert.equal(bad.status, 400);
      assert.deepEqual(Object.keys(bad.body.fields).sort(), ['store_url', 'work_email']);

      const odd = await browser.call('POST', 'join', { work_email: 'cy@cyshop.com', store_url: 'cyshop', source: '<script>alert(1)</script>' });
      assert.equal(odd.status, 201, 'a mangled tag never blocks a sign-up');
      assert.equal(rowFor('cy@cyshop.com').source, null);

      const dup = await createClient(h.siteUrl).call('POST', 'join', { work_email: 'ADA@adathreads.com', store_url: 'ada-threads' });
      assert.equal(dup.status, 409);
      assert.equal(dup.body.code, 'EMAIL_HAS_APPLICATION');
      assert.equal(dup.body.data, undefined, 'nothing about the existing application leaks');

      const before = h.fake.rows.length;
      const bot = createClient(h.siteUrl);
      const trap = await bot.call('POST', 'join', { work_email: 'bot@spam.com', store_url: 'spam', hp_field: 'http://spam' });
      assert.equal(trap.status, 201);
      assert.equal(h.fake.rows.length, before, 'honeypot stores nothing');
      assert.equal(bot.jar.get('rv_wl_session'), undefined, 'and issues no session');
    }

    // ── 5: a doubled click with the same Idempotency-Key is one row ──────────
    {
      const browser = createClient(h.siteUrl);
      const k = key();
      const body = { work_email: 'di@distore.com', store_url: 'distore' };
      const [a, b] = await Promise.all([browser.call('POST', 'join', body, { 'Idempotency-Key': k }), browser.call('POST', 'join', body, { 'Idempotency-Key': k })]);
      assert.deepEqual([a.status, b.status].sort(), [200, 201]);
      assert.equal(h.fake.rows.filter((row) => row.work_email === 'di@distore.com').length, 1);
      assert.equal(a.body.data.application.queue_position, b.body.data.application.queue_position);
    }

    // ── 6: someone halfway through the full form can join with their answers ─
    {
      const browser = createClient(h.siteUrl);
      const started = await browser.call('POST', 'start', { ...STEP1, work_email: 'ed@edstore.com', store_url: 'edstore', source: 'tiktok' }, { 'Idempotency-Key': key() });
      assert.equal(started.status, 201);
      assert.equal(started.body.data.application.queue_position, null);
      assert.equal(rowFor('ed@edstore.com').source, 'tiktok', '?src= is kept on the full form too');
      const joined = await browser.call('POST', 'join', {});
      assert.equal(joined.status, 200, JSON.stringify(joined.body));
      assert.equal(joined.body.data.application.status, 'joined');
      assert.ok(joined.body.data.application.queue_position > 0);
      assert.equal(joined.body.data.application.current_step, 2, 'they continue where they were');
      assert.equal(rowFor('ed@edstore.com').full_name, 'Ada Obi', 'answers kept');
    }

    // Final census: one row per store, a gap-free queue across joins and submits.
    const emails = h.fake.rows.map((row) => row.work_email);
    assert.equal(new Set(emails).size, emails.length, 'no duplicate applications');
    const positions = h.fake.rows.filter((row) => row.waitlist_position).map((row) => row.waitlist_position).sort((x, y) => x - y);
    assert.deepEqual(positions, positions.map((_, index) => index + 1), 'gap-free queue');
    for (const row of h.fake.rows) {
      if (row.status === 'joined') assert.ok(row.joined_at && row.waitlist_position && row.referral_code);
    }

    console.log(`waitlist quick join e2e: ok (${h.fake.rows.length} stores, ${h.emails.length} emails)`);
  } finally {
    await h.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});

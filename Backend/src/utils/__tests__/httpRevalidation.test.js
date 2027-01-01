'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { REVALIDATE, revalidate } = require('../httpRevalidation');

// Raw http.request, not fetch: undici adds `Cache-Control: no-cache` whenever a
// caller sets If-None-Match, and `no-cache` on the *request* forces the
// response to be treated as stale (RFC 9111). Browsers revalidating a stored
// response do not send it, so fetch cannot model this exchange.
function get(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('REVALIDATE keeps the ask-the-origin-every-time guarantee without forbidding a stored body', () => {
  assert.match(REVALIDATE, /private/, 'must stay out of shared caches');
  assert.match(REVALIDATE, /no-cache/, 'must revalidate before every use');
  assert.match(REVALIDATE, /must-revalidate/);
  // The whole point is that a copy MAY be kept so it can be revalidated. A
  // stray 'no-store' here would silently undo the bandwidth saving.
  assert.doesNotMatch(REVALIDATE, /no-store/);
});

test('a revalidated JSON GET answers 304 with no body when the browser revalidates', async () => {
  const app = express();
  app.get('/poll', (req, res) => {
    revalidate(res);
    res.json({ ok: true, value: 42 });
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();

  try {
    const first = await get(port, '/poll');
    assert.equal(first.status, 200);
    assert.equal(first.headers['cache-control'], REVALIDATE);
    assert.ok(first.headers.etag, 'express must emit an ETag for the body to be revalidatable');
    assert.ok(first.body.length > 0);

    const second = await get(port, '/poll', { 'if-none-match': first.headers.etag });
    assert.equal(second.status, 304, 'the repeat poll must not re-send the payload');
    assert.equal(second.body.length, 0);

    // A changed payload must still be delivered in full — revalidation may never
    // hide an update behind a stale ETag.
    const changed = express();
    let version = 1;
    changed.get('/poll', (req, res) => {
      revalidate(res);
      res.json({ ok: true, version: version++ });
    });
    const changedServer = changed.listen(0, '127.0.0.1');
    await new Promise((resolve) => changedServer.once('listening', resolve));
    const changedPort = changedServer.address().port;
    try {
      const a = await get(changedPort, '/poll');
      const b = await get(changedPort, '/poll', { 'if-none-match': a.headers.etag });
      assert.equal(b.status, 200);
      assert.equal(JSON.parse(b.body).version, 2);
    } finally {
      await new Promise((resolve) => changedServer.close(resolve));
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

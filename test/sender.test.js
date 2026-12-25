'use strict';
// The real job function with the real @zcatalyst and web-push packages, against fakes of both services.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { createRequire } = require('node:module');
const { startApp, newBrowser } = require('./helpers');
const { readVapid } = require('../functions/push_sender/push');

const ece = createRequire(path.join(__dirname, '../functions/push_sender/node_modules/web-push/package.json'))('http_ece');
const isClaim = (c) => c.method === 'POST' && c.path === '/table/PushDeliveries/row';
const subscribeMany = async (app, n) => { for (let i = 0; i < n; i++) await app.subscribe(); };

test('a browser can decrypt the message and the push service can check who sent it', async (t) => {
  const app = await startApp(t);
  const browser = await app.subscribe();
  await app.message({ title: 'Größe', body: "It's ready" });
  assert.equal(await app.runJob(), 'success');
  const [{ endpoint, headers, body }] = app.push.received;
  assert.equal(endpoint, browser.endpoint);
  assert.deepEqual(app.push.agent.asked, ['fcm.googleapis.com:443']);
  const text = ece.decrypt(body, { version: 'aes128gcm', privateKey: browser.pair, authSecret: browser.auth }).toString();
  assert.deepEqual(JSON.parse(text), { id: 'news-1', title: 'Größe', body: "It's ready", url: '/app/index.html' });
  assert.equal(headers.topic, 'news-1');
  assert.equal(headers.ttl, '86400');

  const [, token, key] = /^vapid t=(.+), k=(.+)$/.exec(headers.authorization);
  assert.equal(key, app.env.VAPID_PUBLIC_KEY);
  const [head, claims, signature] = token.split('.');
  const point = Buffer.from(key, 'base64url');
  const publicKey = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  const { aud, sub } = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.deepEqual([aud, sub], ['https://fcm.googleapis.com', 'mailto:owner@example.com']);
});

test('all subscribers get it once, over several pages, and the counts match', async (t) => {
  const app = await startApp(t);
  await subscribeMany(app, 23);
  await app.message();
  assert.equal(await app.runJob(undefined, { limits: { page: 5 } }), 'success');
  assert.deepEqual(app.timesSent(), Array(23).fill(1));
  assert.deepEqual(await app.counts(), { id: 'news-1', finished: true, counts: { sending: 0, sent: 23, expired: 0, failed: 0, unknown: 0 } });
  const before = app.fake.calls.length;
  await app.runJob();
  assert.equal(app.push.received.length, 23, 'a job for a finished message sends nothing');
  assert.equal(app.fake.calls.length, before + 1, 'and only looks at the message');
});

test('jobs that overlap do not send twice', async (t) => {
  const app = await startApp(t);
  await subscribeMany(app, 30);
  await app.message();
  // Hold the claims back until many of them are waiting together.
  let waiting = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  app.fake.intercept = async (c) => { if (isClaim(c)) { if (++waiting >= 20) release(); await gate; } };
  const results = await Promise.all([1, 2, 3, 4].map(() => app.runJob()));
  assert.deepEqual(results, Array(4).fill('success'));
  assert.deepEqual(app.timesSent(), Array(30).fill(1));
});

test('a job that died after taking a turn does not lead to a second message', async (t) => {
  const app = await startApp(t);
  await subscribeMany(app, 3);
  await app.message();
  // The messages arrive, but nothing can be saved afterwards.
  app.fake.intercept = async (c) => (c.method === 'PATCH' ? { status: 500, code: 'DOWN' } : undefined);
  assert.equal(await app.runJob(), 'failure');
  assert.equal(app.push.received.length, 3);
  app.fake.intercept = async () => undefined;
  assert.equal((await app.counts()).finished, false);
  assert.equal(await app.runJob(), 'success');
  assert.equal(app.push.received.length, 3);
  assert.deepEqual(await app.counts(), { id: 'news-1', finished: true, counts: { sending: 3, sent: 0, expired: 0, failed: 0, unknown: 0 } });
});

test('a lost answer to the claim: the SDK repeats it, the subscriber still gets the message, once', async (t) => {
  const app = await startApp(t);
  await app.subscribe();
  await app.message();
  let claims = 0;
  app.fake.intercept = async (c) => (isClaim(c) && ++claims === 1 ? 'drop' : undefined);
  assert.equal(await app.runJob(), 'success');
  assert.ok(claims > 1, 'the SDK sent it again');
  assert.equal(app.push.received.length, 1);
});

test('404 and 410 remove the subscription, other errors do not', async (t) => {
  const app = await startApp(t);
  const browsers = [];
  for (let i = 0; i < 6; i++) browsers.push(await app.subscribe());
  const answers = [404, 410, 400, 403, 500, 201];
  app.push.answer = ({ endpoint }) => answers[browsers.findIndex((b) => b.endpoint === endpoint)];
  await app.message();
  assert.equal(await app.runJob(), 'success');
  assert.deepEqual(app.fake.rows.PushSubscriptions.map((r) => r.endpoint), browsers.slice(2).map((b) => b.endpoint));
  assert.deepEqual((await app.counts()).counts, { sending: 0, sent: 1, expired: 2, failed: 3, unknown: 0 });
  assert.deepEqual(app.timesSent(), Array(6).fill(1));
});

test('no answer means unknown, and it is not sent again', async (t) => {
  const app = await startApp(t);
  await app.subscribe();
  app.push.answer = () => 'drop';
  await app.message();
  assert.equal(await app.runJob(), 'success');
  assert.equal(app.push.received.length, 1);
  assert.equal((await app.counts()).counts.unknown, 1);
  assert.equal(app.fake.rows.PushSubscriptions.length, 1);
});

test('429 is repeated after the time the push service asks for, up to three tries', async (t) => {
  const app = await startApp(t);
  await app.subscribe();
  app.push.answer = (_, n) => (n < 3 ? [429, { 'Retry-After': '7' }] : 201);
  await app.message();
  await app.runJob();
  assert.deepEqual(app.waits, [7000, 7000]);
  assert.equal((await app.counts()).counts.sent, 1);

  app.push.answer = () => 429;
  await app.message({ id: 'news-2' });
  await app.runJob();
  assert.equal(app.push.received.length, 6);
  assert.equal((await app.counts('news-2')).counts.failed, 1);

  app.push.answer = () => [429, { 'Retry-After': '3600' }];
  await app.message({ id: 'news-3' });
  await app.runJob();
  assert.equal(app.push.received.length, 7, 'an hour is too long to wait');
});

test('a stored address that is not a push service is never called', async (t) => {
  const app = await startApp(t);
  await app.subscribe();
  app.fake.rows.PushSubscriptions[0].endpoint = 'https://169.254.169.254/latest/meta-data';
  await app.message();
  await app.runJob();
  assert.deepEqual(app.push.agent.asked, []);
  assert.equal((await app.counts()).counts.failed, 1);
});

test('someone who subscribes after the message was written does not get it', async (t) => {
  const app = await startApp(t);
  await app.message();
  app.clock += 1;
  await app.subscribe();
  assert.equal(await app.runJob(), 'success');
  assert.equal(app.push.received.length, 0);
});

test('a job that runs out of time starts the next one, which goes on without repeating anyone', async (t) => {
  const app = await startApp(t);
  await subscribeMany(app, 25);
  await app.message();
  let left = 12;
  const job = app.fake.jobs[0];
  assert.equal(await app.runJob(job, { limits: { page: 10 }, remaining: () => (left-- > 0 ? 900000 : 1000) }), 'success');
  assert.ok(app.push.received.length < 25);
  assert.equal(app.fake.jobs.length, 2);
  const { params } = app.fake.jobs[1];
  assert.equal(params.after, app.fake.rows.PushSubscriptions[9].ROWID, 'after the last page that is done');
  assert.equal((await app.counts()).finished, false);
  assert.equal(await app.runJob(app.fake.jobs[1], { limits: { page: 10 } }), 'success');
  assert.deepEqual(app.timesSent(), Array(25).fill(1));
  assert.equal((await app.counts()).finished, true);
});

test('jobs without time do not start each other for ever', async (t) => {
  const app = await startApp(t);
  await app.subscribe();
  await app.message();
  assert.equal(await app.runJob(undefined, { remaining: () => 1000 }), 'failure');
  assert.equal(app.fake.jobs.length, 1);
});

test('a subscriber skipped by an error keeps the message open, also across jobs', async (t) => {
  const app = await startApp(t);
  await subscribeMany(app, 12);
  await app.message();
  const missed = app.fake.rows.PushSubscriptions[0].endpoint_hash;
  app.fake.intercept = async (c) => (isClaim(c) && c.body[0].delivery_key.endsWith(missed) ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  let left = 7;
  assert.equal(await app.runJob(undefined, { limits: { page: 5 }, remaining: () => (left-- > 0 ? 900000 : 1000) }), 'success');
  app.fake.intercept = async () => undefined;
  assert.equal(app.fake.jobs[1].params.incomplete, 'yes');
  assert.equal(await app.runJob(app.fake.jobs[1]), 'failure');
  assert.equal((await app.counts()).finished, false);
  assert.equal(app.push.received.length, 11);
  await app.message(); // the same request again
  assert.equal(await app.runJob(), 'success');
  assert.deepEqual(app.timesSent(), Array(12).fill(1));
  assert.equal((await app.counts()).finished, true);
});

test('wrong keys stop the job before anyone loses their turn, and are not logged', async (t) => {
  const app = await startApp(t);
  await app.subscribe();
  await app.message();
  const other = newBrowser().pair.getPrivateKey('base64url');
  for (const change of [{ VAPID_PRIVATE_KEY: other }, { VAPID_PRIVATE_KEY: '' }, { VAPID_PRIVATE_KEY: 'x!' }, { VAPID_PUBLIC_KEY: 'replace-me' }, { VAPID_SUBJECT: 'me' }]) {
    Object.assign(process.env, app.env, { VAPID_SUBJECT: 'mailto:owner@example.com' }, change);
    assert.equal(await app.runJob(), 'failure', JSON.stringify(Object.keys(change)));
  }
  assert.equal(app.fake.rows.PushDeliveries.length, 0);
  assert.equal(app.logged.join().includes(other), false);
  assert.throws(() => readVapid({ ...app.env, VAPID_PRIVATE_KEY: other }), (err) => !err.message.includes(other));
});

test('logs contain no endpoint, no subscriber key and no private key', async (t) => {
  const app = await startApp(t);
  const browsers = [];
  for (let i = 0; i < 4; i++) browsers.push(await app.subscribe());
  app.push.answer = (_, n) => [201, 403, 500, 'drop'][n - 1];
  app.fake.intercept = async (c) => (c.method === 'PATCH' ? { status: 500, code: 'DOWN' } : undefined);
  await app.message();
  await app.runJob();
  const text = app.logged.join('\n');
  assert.match(text, /answered 403/);
  for (const secret of [app.env.VAPID_PRIVATE_KEY, app.adminKey, ...browsers.flatMap((b) => [b.endpoint, b.subscription.keys.auth, b.subscription.keys.p256dh])]) {
    assert.equal(text.includes(secret), false);
  }
});

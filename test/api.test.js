'use strict';
// The real handler and the real @zcatalyst packages, against a fake Catalyst.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, newBrowser } = require('./helpers');
const { TABLES } = require('../dev/tables');

test('config gives out the public key and nothing else', async (t) => {
  const app = await startApp(t);
  assert.deepEqual((await app.call('GET', '/config')).body, { publicKey: app.env.VAPID_PUBLIC_KEY });
  process.env.VAPID_PUBLIC_KEY = 'replace-me';
  assert.equal((await app.call('GET', '/config')).status, 500);
});

test('subscribe, subscribe again with new keys, unsubscribe', async (t) => {
  const app = await startApp(t);
  const rows = app.fake.rows.PushSubscriptions;
  const browser = await app.subscribe();
  await app.subscribe(browser);
  assert.equal(rows.length, 1);

  const { subscription } = newBrowser(browser.endpoint);
  app.clock += 1000;
  await app.call('POST', '/subscriptions', subscription);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].p256dh, subscription.keys.p256dh);
  assert.equal(Number(rows[0].created_ms), app.clock - 1000, 'the time of the first subscription stays');

  const remove = () => app.call('POST', '/subscriptions/remove', { endpoint: browser.endpoint });
  assert.deepEqual((await remove()).body, { subscribed: false });
  assert.equal(rows.length, 0);
  assert.equal((await remove()).status, 200, 'twice is fine');
});

test('endpoints that differ only in upper and lower case are two browsers', async (t) => {
  const app = await startApp(t);
  const upper = await app.subscribe(newBrowser('https://fcm.googleapis.com/fcm/send/ABC'));
  const lower = await app.subscribe(newBrowser('https://fcm.googleapis.com/fcm/send/abc'));
  assert.equal(app.fake.rows.PushSubscriptions.length, 2);
  await app.call('POST', '/subscriptions/remove', { endpoint: upper.endpoint });
  assert.deepEqual(app.fake.rows.PushSubscriptions.map((r) => r.endpoint), [lower.endpoint]);
});

test('subscribing at the same moment gives one row', async (t) => {
  const app = await startApp(t);
  const browser = newBrowser();
  await Promise.all(Array.from({ length: 10 }, () => app.subscribe(browser)));
  assert.equal(app.fake.rows.PushSubscriptions.length, 1);
});

test('an unknown address is never stored', async (t) => {
  const app = await startApp(t);
  const { subscription } = newBrowser();
  for (const endpoint of ['https://example.com/x', 'http://169.254.169.254/latest', 'https://fcm.googleapis.com.example.com/x']) {
    assert.equal((await app.call('POST', '/subscriptions', { ...subscription, endpoint })).status, 400);
  }
  assert.equal(app.fake.calls.length, 0);
});

for (const [what, table, route] of [
  ['subscription', 'PushSubscriptions', (app) => app.call('POST', '/subscriptions', newBrowser().subscription)],
  ['message', 'PushMessages', (app) => app.message()],
]) {
  test(`a lost answer to the insert of a ${what} is not an error`, async (t) => {
    const app = await startApp(t);
    let sent = 0;
    app.fake.intercept = async (c) => (c.method === 'POST' && c.path === `/table/${table}/row` && ++sent === 1 ? 'drop' : undefined);
    assert.ok((await route(app)).status < 300);
    assert.ok(sent > 1, 'the SDK sent it again');
    assert.equal(app.fake.rows[table].length, 1);
  });
}

test('sending needs the admin key', async (t) => {
  const app = await startApp(t);
  const body = { id: 'a', title: 'a', body: 'a' };
  for (const headers of [{}, { 'x-admin-key': '' }, { 'x-admin-key': 'wrong' }, { 'x-admin-key': app.env.ADMIN_KEY_HASH }]) {
    assert.equal((await app.call('POST', '/messages', body, headers)).status, 401);
    assert.equal((await app.call('GET', '/messages/a', undefined, headers)).status, 401);
  }
  for (const hash of ['', 'replace-me']) {
    process.env.ADMIN_KEY_HASH = hash;
    assert.equal((await app.admin('POST', '/messages', body)).status, 500, 'closed while it is not configured');
  }
  assert.equal(app.fake.calls.length, 0);
});

test('a message is saved before its job starts, and the same id never makes a second one', async (t) => {
  const app = await startApp(t);
  const first = await app.message();
  assert.equal(first.status, 202);
  assert.deepEqual(app.fake.jobs[0].params, { message_id: 'news-1', after: '0', incomplete: 'no' });
  assert.equal(app.fake.jobs[0].target_name, 'push_sender');
  assert.equal(app.fake.jobs[0].jobpool_name, 'push_jobs');

  assert.equal((await app.message()).status, 202, 'not finished, so the job is started again');
  assert.equal((await app.message({ body: 'Other text' })).status, 409);
  assert.equal(app.fake.rows.PushMessages.length, 1);
  assert.equal(app.fake.jobs.length, 2);

  app.fake.rows.PushMessages[0].finished_ms = '1';
  assert.deepEqual((await app.message()).body, { id: 'news-1', finished: true });
  assert.equal(app.fake.jobs.length, 2, 'finished, so no job');
});

test('if the job cannot be started, the same request can be sent again', async (t) => {
  const app = await startApp(t);
  app.fake.intercept = async ({ path: p }) => (p === '/job_scheduling/job' ? { status: 429, code: 'TOO_MANY_REQUESTS' } : undefined);
  assert.equal((await app.message()).status, 500);
  app.fake.intercept = async () => undefined;
  assert.equal((await app.message()).status, 202);
  assert.equal(app.fake.rows.PushMessages.length, 1);
  assert.equal(app.fake.jobs.length, 1);
});

test('bad messages', async (t) => {
  const app = await startApp(t);
  for (const change of [
    { id: '' }, { id: 'A' }, { id: "x' OR '1'='1" }, { id: 'x'.repeat(33) }, { id: 5 }, { title: '' }, { title: 'x'.repeat(101) }, { body: ' ' }, { body: 'x'.repeat(256) },
    { url: 'https://example.com' }, { url: '//example.com' }, { url: '/\\example.com' }, { url: 'javascript:alert(1)' }, { url: '' }, { url: null }, { url: `/${'x'.repeat(255)}` },
  ]) assert.equal((await app.message(change)).status, 400, JSON.stringify(change));
  assert.equal((await app.admin('POST', '/messages', '{oops')).status, 400);
  assert.equal((await app.admin('POST', '/messages', '[]')).status, 400);
  assert.equal((await app.message({ title: 'x'.repeat(20000) })).status, 413);
  assert.equal((await app.call('POST', '/subscriptions', '{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await app.call('GET', '/subscriptions')).status, 404);
  assert.equal((await app.admin('GET', '/messages/unknown')).status, 404);
  assert.equal(app.fake.rows.PushMessages.length, 0);
  assert.equal((await app.message({ title: "It's \u{1F389}", url: undefined })).status, 202);
  assert.equal(app.fake.rows.PushMessages[0].url, './');
});

for (const [table, column] of [['PushSubscriptions', 'endpoint_hash'], ['PushMessages', 'message_id'], ['PushDeliveries', 'delivery_key']]) {
  test(`nothing is stored or sent while ${table}.${column} is not unique`, async (t) => {
    const tables = structuredClone(TABLES);
    tables[table][column].unique = false;
    const app = await startApp(t, { tables });
    assert.equal((await app.call('POST', '/subscriptions', newBrowser().subscription)).status, 500);
    assert.equal((await app.message()).status, 500);
    assert.match(app.logged.join(), new RegExp(`${table}\\.${column} must exist and have "Is Unique" ticked`));
    assert.equal(app.fake.rows.PushSubscriptions.length + app.fake.rows.PushMessages.length + app.fake.jobs.length, 0);
  });
}

test('every SDK call uses an explicit scope and its own app', () => {
  const root = path.join(__dirname, '../functions');
  for (const [name, argument] of [['push_api', 'req'], ['push_sender', 'context']]) {
    const source = fs.readdirSync(path.join(root, name)).filter((f) => f.endsWith('.js'))
      .map((f) => fs.readFileSync(path.join(root, name, f), 'utf8').replace(/^\s*\/\/.*$/gm, '')).join('\n');
    assert.deepEqual([...source.matchAll(/new (?:Datastore|JobScheduling)\(([^)]*)\)/g)].map((m) => m[1]), ['app', 'app']);
    assert.deepEqual([...source.matchAll(/zcAuth\.init\(([^)]*)\)/g)].map((m) => m[1]), [`${argument}, { scope: 'admin' }`]);
  }
});

'use strict';
// Runs client/sw.js with a small stand-in for the browser.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../client/sw.js'), 'utf8');

function startWorker(windows = []) {
  const handlers = {};
  const seen = { shown: [], opened: [], posted: [] };
  const self = {
    addEventListener: (name, handler) => { handlers[name] = handler; },
    location: { origin: 'https://site.example' },
    registration: {
      scope: 'https://site.example/app/',
      showNotification: async (title, options) => { seen.shown.push({ title, ...options }); },
    },
    clients: { matchAll: async () => windows, openWindow: async (url) => { seen.opened.push(url); } },
  };
  vm.runInNewContext(SOURCE, { self, URL, fetch: async (url, { body }) => { seen.posted.push([url, JSON.parse(body)]); } });
  const fire = async (name, event) => {
    let work;
    handlers[name]({ waitUntil: (promise) => { work = promise; }, ...event });
    await work;
  };
  return { seen, fire };
}
const click = (url) => ({ notification: { close() {}, data: { url } } });

test('a push always shows a notification, also when the data cannot be read', async () => {
  const { seen, fire } = startWorker();
  await fire('push', { data: { json: () => ({ id: 'news-1', title: 'News', body: 'Hello', url: '/app/a' }) } });
  await fire('push', { data: null });
  assert.equal(seen.shown[0].title, 'News');
  assert.equal(seen.shown[0].tag, 'news-1');
  assert.equal(seen.shown[1].title, 'News');
});

test('a click opens pages of this site only', async () => {
  const { seen, fire } = startWorker();
  for (const url of ['/app/a?b=1', './', undefined, 'https://example.com/', '//example.com']) await fire('notificationclick', click(url));
  const home = 'https://site.example/app/';
  assert.deepEqual(seen.opened, ['https://site.example/app/a?b=1', home, home, home, home]);
});

test('a click focuses a page that is already open', async () => {
  let focused = 0;
  const { seen, fire } = startWorker([{ url: 'https://site.example/app/a', focus: () => { focused++; } }]);
  await fire('notificationclick', click('/app/a'));
  assert.equal(focused, 1);
  assert.equal(seen.opened.length, 0);
});

test('a replaced subscription is reported', async () => {
  const { seen, fire } = startWorker();
  await fire('pushsubscriptionchange', { oldSubscription: { endpoint: 'old' }, newSubscription: { endpoint: 'new' } });
  assert.deepEqual(seen.posted, [['/server/push_api/subscriptions', { endpoint: 'new' }], ['/server/push_api/subscriptions/remove', { endpoint: 'old' }]]);
});

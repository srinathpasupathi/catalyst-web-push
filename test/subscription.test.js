'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { newBrowser } = require('./helpers');
const { isAllowedEndpoint, parseSubscription } = require('../functions/push_api/subscription');

test('endpoints of the known push services are allowed', () => {
  for (const endpoint of [
    'https://fcm.googleapis.com/fcm/send/dGhpcw:APA91b_x-y',
    'https://fcm.googleapis.com/wp/dGhpcw:APA91b',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAAB_x-y=',
    'https://web.push.apple.com/QGuQyavXutnMH',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2bx%3d%3d',
  ]) assert.equal(isAllowedEndpoint(endpoint), true, endpoint);
});

test('every other address is refused', () => {
  for (const endpoint of [
    'https://example.com/push', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://localhost/x', 'https://169.254.169.254/latest/meta-data',
    'http://fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com:8443/x', 'https://fcm.googleapis.com:443/x',
    'https://fcm.googleapis.com.example.com/x', 'https://evil-fcm.googleapis.com/x', 'https://fcm.googleapis.com./x',
    'https://notify.windows.com.example.com/x', 'https://evilnotify.windows.com/x', 'https://push.apple.com/x', 'https://evilpush.apple.com/x',
    'https://fcm.googleapis.com@example.com/x', 'https://user:pw' + '@fcm.googleapis.com/x', 'https://example.com/#.push.apple.com/x',
    'https://example.com\\.push.apple.com/x', 'https://example.com\\@fcm.googleapis.com/x', 'https://fcm.googleapis.com\\@example.com/x',
    'https://fcm.googleapis.com/x\\y', 'https://fcm.googleapis.com/x y', 'https://fcm.googleapis.com/x\nHost: a', ' https://fcm.googleapis.com/x',
    'https://FCM.googleapis.com/x', 'https://fcm.googleapis.com', 'https://fcm.googleapis.com/x#y', '//fcm.googleapis.com/x', 'file:///etc/passwd',
    `https://fcm.googleapis.com/${'a'.repeat(2000)}`, '', undefined, null, 5, {}, ['https://fcm.googleapis.com/x'],
  ]) assert.equal(isAllowedEndpoint(endpoint), false, String(endpoint).slice(0, 80));
});

test('keys must have the right length and be a point on the curve', () => {
  const { subscription } = newBrowser();
  assert.deepEqual(parseSubscription(subscription), { endpoint: subscription.endpoint, ...subscription.keys });
  const point = Buffer.from(subscription.keys.p256dh, 'base64url');
  const offCurve = Buffer.from(point);
  offCurve[64] ^= 1;
  for (const p256dh of [undefined, '', 'abc', point.subarray(1).toString('base64url'), offCurve.toString('base64url'), `${subscription.keys.p256dh}'`]) {
    assert.equal(parseSubscription({ ...subscription, keys: { ...subscription.keys, p256dh } }), null, String(p256dh));
  }
  for (const auth of [undefined, 'abc', 'A'.repeat(43), {}]) {
    assert.equal(parseSubscription({ ...subscription, keys: { ...subscription.keys, auth } }), null, String(auth));
  }
  for (const input of [null, undefined, {}, { endpoint: subscription.endpoint }]) assert.equal(parseSubscription(input), null);
});

test('both functions use the same check', () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, '../functions', name, 'subscription.js'), 'utf8');
  assert.equal(read('push_api'), read('push_sender'));
});

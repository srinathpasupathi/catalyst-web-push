'use strict';
// Checks a push subscription that came from outside. push_api and push_sender hold the
// same copy of this file, because each function is deployed on its own. A test compares them.
//
// The endpoint is an address that the server will call later. Without this check, anyone
// could make the server send requests to an address of their choice.
const crypto = require('node:crypto');

// The push services behind Chrome, Firefox, Safari and Edge. An entry that starts with a dot
// allows every host below that domain. Only add domains that belong to a push service.
const PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  '.push.apple.com',
  '.notify.windows.com',
];
const MAX_ENDPOINT = 2000;

function isAllowedEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT) return false;
  // Strict on purpose: lower case host, no port, no user name, no backslash, no spaces, no fragment.
  // Then no two URL parsers can disagree about which host this is.
  const match = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/[A-Za-z0-9._~:/?=&%+,;!$'()*@-]+$/.exec(endpoint);
  if (!match) return false;
  return PUSH_HOSTS.some((host) => (host.startsWith('.') ? match[1].endsWith(host) : match[1] === host));
}

function decode(value, bytes) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(value)) return null;
  const data = Buffer.from(value, 'base64url');
  return data.length === bytes ? data : null;
}

// The browser's public key must be a point on the P-256 curve, or encryption fails later.
function isPublicKey(value) {
  const point = decode(value, 65);
  if (!point || point[0] !== 4) return false;
  try {
    crypto.createPublicKey({
      format: 'jwk',
      key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
    });
    return true;
  } catch {
    return false;
  }
}

// Returns a clean subscription, or null.
function parseSubscription(input) {
  const { endpoint, keys } = input || {};
  if (!isAllowedEndpoint(endpoint) || !keys || !isPublicKey(keys.p256dh) || !decode(keys.auth, 16)) return null;
  return { endpoint, p256dh: keys.p256dh, auth: keys.auth };
}

// Whoever knows an endpoint can address that browser, so it is never logged or put in a query.
// Lower case hex also avoids a trap: endpoints use both cases, and = in ZCQL does not tell them apart.
const hashEndpoint = (endpoint) => crypto.createHash('sha256').update(endpoint).digest('hex');

module.exports = { isAllowedEndpoint, isPublicKey, parseSubscription, hashEndpoint };

'use strict';
// Encrypts and sends one push message with the web-push package.
const crypto = require('node:crypto');
const https = require('node:https');
const { isPublicKey } = require('./subscription');

const TIMEOUT_MS = 10 * 1000;
const TTL_SECONDS = 24 * 60 * 60; // How long the push service keeps the message for a browser that is offline
const DEFAULT_RETRY_MS = 5 * 1000;

// Checks the keys and never puts one into an error message.
function readVapid({ VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject }) {
  if (!isPublicKey(publicKey)) throw new Error('VAPID_PUBLIC_KEY is not set to a VAPID public key');
  let matches = false;
  try {
    const pair = crypto.createECDH('prime256v1');
    pair.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    matches = pair.getPublicKey('base64url') === publicKey;
  } catch { /* not a private key */ }
  if (!matches) throw new Error('VAPID_PRIVATE_KEY is missing or does not belong to VAPID_PUBLIC_KEY');
  if (!/^(mailto:[^\s@]+@[^\s@]+\.[^\s@]+|https:\/\/[^\s/]+\.[^\s/]+.*)$/.test(subject || '')) {
    throw new Error('VAPID_SUBJECT must be a mailto: address or an https: page where a push service can reach you');
  }
  return { publicKey, privateKey, subject };
}

// push(subscriber, message) resolves to { status, retryAfterMs }. status is undefined when there was no answer.
function createPush({ vapid, agent = new https.Agent({ keepAlive: false }) }) {
  // No kept-alive connections: one that the push service has just closed would look like a lost message.
  return async ({ endpoint, p256dh, auth }, { id, title, body, url }) => {
    const { sendNotification } = await import('web-push');
    try {
      const { statusCode } = await sendNotification(
        { endpoint, keys: { p256dh, auth } },
        JSON.stringify({ id, title, body, url }),
        // topic: while a browser is offline, a push service keeps only one message with the same topic.
        // web-push does not follow redirects, so the address that was checked is the address that is called.
        { vapidDetails: vapid, TTL: TTL_SECONDS, topic: id, timeout: TIMEOUT_MS, agent },
      );
      return { status: statusCode };
    } catch (err) {
      // Never pass this error on: it holds the endpoint.
      return { status: err.statusCode, retryAfterMs: retryAfter(err.headers) };
    }
  };
}

function retryAfter(headers) {
  const value = headers?.['retry-after'];
  if (value === undefined) return DEFAULT_RETRY_MS;
  const ms = /^\d{1,9}$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isNaN(ms) ? DEFAULT_RETRY_MS : Math.max(ms, 1000);
}

module.exports = { createPush, readVapid };

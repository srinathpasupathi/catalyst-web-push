'use strict';
// Routes: two public ones for browsers, two for the admin who sends messages.
const crypto = require('node:crypto');
const { isAllowedEndpoint, isPublicKey, parseSubscription, hashEndpoint } = require('./subscription');

const MAX_BODY_BYTES = 16 * 1024;

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const bad = (message) => new HttpError(400, 'invalid_input', message);

function createHandler({ openStore, now = Date.now, log = console }) {
  return async (req, res) => {
    try {
      const path = new URL(req.url, 'http://local').pathname.replace(/\/+$/, '');
      const route = `${req.method} ${path}`;

      if (route === 'GET /config') return send(res, 200, { publicKey: publicKey() });

      if (route === 'POST /subscriptions') {
        const subscription = parseSubscription(await readJson(req));
        if (!subscription) throw bad('This is not a subscription from a push service that this server knows');
        const store = await openStore(req);
        await store.assertUniqueColumns();
        await store.saveSubscription({ ...subscription, hash: hashEndpoint(subscription.endpoint), now: now() });
        return send(res, 200, { subscribed: true });
      }
      // The endpoint works like a password here: only the browser it belongs to knows it.
      // It travels in the body, because addresses end up in access logs.
      if (route === 'POST /subscriptions/remove') {
        const { endpoint } = await readJson(req);
        if (!isAllowedEndpoint(endpoint)) throw bad('endpoint is not valid');
        await (await openStore(req)).removeSubscription(hashEndpoint(endpoint));
        return send(res, 200, { subscribed: false });
      }

      if (route === 'POST /messages') {
        requireAdmin(req);
        return await queueMessage(req, res);
      }
      const [, id] = /^GET \/messages\/([a-z0-9-]{1,32})$/.exec(route) || [];
      if (id) {
        requireAdmin(req);
        const store = await openStore(req);
        const message = await store.findMessage(id);
        if (!message) throw new HttpError(404, 'not_found', 'No such message');
        return send(res, 200, { id, finished: message.finishedAt > 0, counts: await store.countDeliveries(id) });
      }
      throw new HttpError(404, 'not_found', 'No such route');
    } catch (err) {
      if (err instanceof HttpError) return send(res, err.status, { error: err.code, message: err.message });
      // SDK errors can carry request headers with tokens, so log these two fields only.
      log.error(`push_api failed: ${err?.code || ''} ${err?.message || ''}`);
      return send(res, 500, { error: 'server_error', message: 'Something went wrong. It is safe to send the same request again.' });
    }
  };

  // The id is chosen by the sender. The same id again never makes a second message: it starts the
  // job again if the message is not finished, and the job skips everyone who had a turn.
  async function queueMessage(req, res) {
    const message = parseMessage(await readJson(req));
    const store = await openStore(req);
    await store.assertUniqueColumns();
    const { created, saved } = await store.saveMessage({ ...message, now: now() });
    if (!created && ['title', 'body', 'url'].some((field) => saved[field] !== message[field])) {
      throw new HttpError(409, 'id_used', 'This id belongs to a message with another text. Choose a new id.');
    }
    if (saved.finishedAt > 0) return send(res, 200, { id: message.id, finished: true });
    await store.submitJob(message.id);
    return send(res, 202, { id: message.id, finished: false });
  }
}

function publicKey() {
  const key = process.env.VAPID_PUBLIC_KEY;
  if (!isPublicKey(key)) throw new Error('VAPID_PUBLIC_KEY is not set to a VAPID public key');
  return key;
}

function requireAdmin(req) {
  const expected = process.env.ADMIN_KEY_HASH || '';
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error('ADMIN_KEY_HASH is not set to a SHA-256 hash, so sending is closed');
  const given = crypto.createHash('sha256').update(String(req.headers['x-admin-key'] || '')).digest();
  if (!crypto.timingSafeEqual(given, Buffer.from(expected, 'hex'))) throw new HttpError(401, 'unauthorized', 'Wrong or missing admin key');
}

function parseMessage({ id, title, body, url = './' }) {
  // At most 32 of these characters, because the id is also the Topic header of the push request.
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(id)) throw bad('id must have 1 to 32 lower case letters, digits or hyphens');
  // Only pages of your own site: a path, or "./" for the page itself. "//host" would be another site.
  if (typeof url !== 'string' || !/^(\.\/|\/(?!\/)[A-Za-z0-9._~:/?#=&%+,;!$'()*@-]*)$/.test(url) || url.length > 255) {
    throw bad('url must be a path on your own site that starts with one slash');
  }
  return { id, title: parseText(title, 'title', 100), body: parseText(body, 'body', 255), url };
}

function parseText(value, name, max) {
  if (typeof value !== 'string') throw bad(`${name} is required`);
  const clean = value.replace(/\p{Cc}/gu, ' ').trim();
  if (!clean || clean.length > max) throw bad(`${name} must have 1 to ${max} characters`);
  return clean;
}

async function readJson(req) {
  // A page on another site cannot send this content type without a CORS preflight, which is not answered.
  if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'not_json', 'Send Content-Type: application/json');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BODY_BYTES) throw new HttpError(413, 'too_large', 'Body is too large');
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('Body is not valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Body must be a JSON object');
  return body;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

module.exports = { createHandler };

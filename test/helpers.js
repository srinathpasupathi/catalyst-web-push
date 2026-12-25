'use strict';
// Starts a fake Catalyst, the real API handler, and a fake push service that the real web-push package talks to.
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const crypto = require('node:crypto');
const { startFakeCatalyst, CATALYST_HEADERS } = require('../dev/fake-catalyst');
const { TABLES } = require('../dev/tables');
const { newKeys } = require('../scripts/new-keys');
const { hashEndpoint } = require('../functions/push_api/subscription');

function newBrowser(endpoint = `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}:abc`) {
  const pair = crypto.createECDH('prime256v1');
  pair.generateKeys();
  const auth = crypto.randomBytes(16);
  return {
    pair, auth, subscription: { endpoint, expirationTime: null, keys: { p256dh: pair.getPublicKey('base64url'), auth: auth.toString('base64url') } },
  };
}

// Connects every https request to a local server instead, without TLS. The host that was asked for is in `asked`.
class LocalAgent extends https.Agent {
  constructor(port) {
    super({ keepAlive: false });
    this.port = port;
    this.asked = [];
  }

  createConnection(options) {
    this.asked.push(`${options.host}:${options.port}`);
    return net.connect(this.port, '127.0.0.1');
  }
}

async function startPushService() {
  const service = { received: [], answer: () => 201 };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = { endpoint: `https://${req.headers.host}${req.url}`, headers: req.headers, body: Buffer.concat(chunks) };
    service.received.push(call);
    const answer = await service.answer(call, service.received.length);
    if (answer === 'drop') return req.socket.destroy();
    const [status, headers] = [answer].flat();
    return res.writeHead(status, headers).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  service.agent = new LocalAgent(server.address().port);
  service.stop = () => { server.closeAllConnections(); server.close(); };
  return service;
}

async function startApp(t, { tables = structuredClone(TABLES) } = {}) {
  const { env, adminKey } = newKeys();
  Object.assign(process.env, env, { VAPID_SUBJECT: 'mailto:owner@example.com', JOB_POOL: 'push_jobs' });
  const fake = await startFakeCatalyst(tables);
  const push = await startPushService();
  const logged = [];
  const log = { log: (line) => logged.push(line), error: (line) => logged.push(line) };
  // The store remembers that it checked the columns, so load it again for each app.
  delete require.cache[require.resolve('../functions/push_api/store')];
  const { openStore } = require('../functions/push_api/store');
  const { createHandler } = require('../functions/push_api/api');
  const { createJob } = require('../functions/push_sender/job');
  const app = { fake, push, logged, env, adminKey, clock: Date.parse('2026-12-01T00:00:00Z') };
  const handler = createHandler({ openStore, now: () => app.clock, log });
  const server = http.createServer((req, res) => { Object.assign(req.headers, CATALYST_HEADERS); handler(req, res); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { server.closeAllConnections(); server.close(); push.stop(); await fake.stop(); });

  app.call = async (method, path, body, headers = {}) => {
    const response = await fetch(base + path, {
      method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      body: typeof body === 'string' ? body : body && JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  app.admin = (method, path, body) => app.call(method, path, body, { 'x-admin-key': adminKey });
  app.subscribe = async (browser = newBrowser()) => {
    const { status } = await app.call('POST', '/subscriptions', browser.subscription);
    if (status !== 200) throw new Error(`subscribe answered ${status}`);
    return { ...browser, endpoint: browser.subscription.endpoint, hash: hashEndpoint(browser.subscription.endpoint) };
  };
  app.message = (change) => app.admin('POST', '/messages', { id: 'news-1', title: 'News', body: 'Hello', url: '/app/index.html', ...change });
  app.waits = [];
  // Runs one job function the way Catalyst would, with the parameters of a submitted job.
  app.runJob = async (job = fake.jobs.at(-1), { remaining = () => 900000, limits } = {}) => {
    let result = 'not closed';
    const handle = createJob({
      agent: push.agent, now: () => app.clock, log, limits: { wait: async (ms) => { app.waits.push(ms); }, ...limits },
    });
    await handle({ getJobParam: (name) => job.params[name] }, {
      catalystHeaders: CATALYST_HEADERS,
      getRemainingExecutionTimeMs: () => String(remaining()),
      closeWithSuccess: () => { result = 'success'; },
      closeWithFailure: () => { result = 'failure'; },
    });
    return result;
  };
  app.counts = async (id = 'news-1') => (await app.admin('GET', `/messages/${id}`)).body;
  // How many times each endpoint was called.
  app.timesSent = () => Object.values(Object.groupBy(push.received, (r) => r.endpoint)).map((list) => list.length);
  return app;
}

module.exports = { startApp, newBrowser };

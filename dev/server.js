'use strict';
// npm run dev: the page and both functions on this computer, with a fake Catalyst behind them. Data is in memory.
// It only listens on 127.0.0.1. The sender is the real one: if your browser subscribed, it calls the real push service.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { startFakeCatalyst, CATALYST_HEADERS } = require('./fake-catalyst');
const { TABLES } = require('./tables');
const { newKeys } = require('../scripts/new-keys');

const PORT = Number(process.env.PORT || 3000);
const CLIENT = path.join(__dirname, '..', 'client');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

async function main() {
  const { env, adminKey } = newKeys();
  Object.assign(process.env, env, { VAPID_SUBJECT: process.env.VAPID_SUBJECT || 'mailto:dev@example.com', JOB_POOL: 'push_jobs' });
  const fake = await startFakeCatalyst(TABLES);
  const api = require('../functions/push_api');
  const job = require('../functions/push_sender');
  fake.onJob = ({ params }) => job({ getJobParam: (name) => params[name] }, {
    catalystHeaders: CATALYST_HEADERS,
    getRemainingExecutionTimeMs: () => 900000,
    closeWithSuccess: () => console.log('job: success'),
    closeWithFailure: () => console.log('job: failure'),
  });

  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://local');
    if (pathname.startsWith('/server/push_api')) {
      req.url = req.url.slice('/server/push_api'.length) || '/';
      Object.assign(req.headers, CATALYST_HEADERS);
      return api(req, res);
    }
    if (pathname === '/') return res.writeHead(302, { Location: '/app/index.html' }).end();
    const file = path.join(CLIENT, path.normalize(pathname.replace(/^\/app/, '')));
    try {
      if (!file.startsWith(CLIENT + path.sep)) throw new Error('outside client');
      const data = await fs.readFile(file);
      return res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
    } catch {
      return res.writeHead(404).end('Not found');
    }
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/app/index.html\nAdmin key for this run: ${adminKey}`));
}

main();

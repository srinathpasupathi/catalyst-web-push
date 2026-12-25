'use strict';
// A small in-memory stand-in for the Catalyst REST calls that this repo makes, so the real @zcatalyst
// packages run in tests and in `npm run dev`. It knows unique and mandatory columns, column lengths, numbers
// that come back as text, LIMIT that counts from 1, and at most 300 rows per SELECT.
// It is not proof of how the real service behaves.
const http = require('node:http');

const MAX_ROWS = 300;
// In a query, = ignores upper and lower case. A unique column does not.
const sameText = (a, b) => String(a ?? '').toLowerCase() === b.toLowerCase();
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

async function startFakeCatalyst(tables) {
  const fake = {
    rows: Object.fromEntries(Object.keys(tables).map((name) => [name, []])),
    calls: [],
    jobs: [],
    onJob: () => {}, // called with the job after it was accepted
    // Tests can set this to break things: return 'drop' to do the work and lose the answer,
    // or { status, code } to refuse. May be async.
    intercept: async () => undefined,
  };
  let nextId = 1000n;

  function check(table, row, self) {
    for (const [column, value] of Object.entries(row)) {
      if (column === 'ROWID') continue;
      const rule = tables[table][column];
      if (!rule) throw fail(400, 'INVALID_COLUMN', `No column ${column} in ${table}`);
      if (rule.type === 'int' && !/^\d{1,19}$/.test(String(value))) throw fail(400, 'INVALID_INPUT', `${column} must be a number`);
      if (rule.max && String(value).length > rule.max) throw fail(400, 'INVALID_INPUT', `${column} is too long`);
      if (rule.unique && fake.rows[table].some((other) => other !== self && other[column] === String(value))) {
        throw fail(409, 'DUPLICATE_VALUE', `Duplicate value for ${column}`);
      }
    }
    for (const [column, rule] of Object.entries(tables[table])) {
      const value = column in row ? row[column] : self?.[column];
      if (rule.mandatory && (value === undefined || value === null || value === '')) throw fail(400, 'MANDATORY_MISSING', `${column} is mandatory`);
    }
  }
  const asText = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, String(v)]));
  const isInt = (table, column) => column === 'ROWID' || tables[table][column].type === 'int';

  function select(zcql) {
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: GROUP BY (\w+))?(?: ORDER BY (\w+) (ASC|DESC))?(?: LIMIT (\d+), (\d+))?$/.exec(zcql);
    if (!m || !tables[m[2]]) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${zcql}`);
    const [, columns, table, where, group, order, direction, from = '1', limit = String(MAX_ROWS)] = m;
    if (Number(limit) > MAX_ROWS) throw fail(400, 'ZCQL_ERROR', 'Too many rows in LIMIT');
    let rows = [...fake.rows[table]];
    for (const part of where ? where.split(' AND ') : []) {
      const c = /^(\w+) (?:(=|<=|>=|<|>) ('[^']*'|\d+)|IN \(('[^']*'(?:,'[^']*')*)\))$/.exec(part);
      if (!c || (c[1] !== 'ROWID' && !tables[table][c[1]])) throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${part}`);
      const [, column, op, value, list] = c;
      if (list) {
        const wanted = list.slice(1, -1).split("','");
        rows = rows.filter((row) => wanted.some((text) => sameText(row[column], text)));
      } else if (value.startsWith("'")) {
        if (op !== '=') throw fail(400, 'ZCQL_ERROR', `The fake cannot run: ${part}`);
        rows = rows.filter((row) => sameText(row[column], value.slice(1, -1)));
      } else {
        const b = BigInt(value);
        rows = rows.filter((row) => {
          const a = BigInt(row[column]);
          return { '=': a === b, '<=': a <= b, '>=': a >= b, '<': a < b, '>': a > b }[op];
        });
      }
    }
    if (order) {
      const key = (row) => (isInt(table, order) ? BigInt(row[order]) : row[order]);
      rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (direction === 'DESC' ? -1 : 1));
    }
    const names = columns.split(', ');
    const count = names.includes('COUNT(ROWID)');
    let result = rows;
    if (group) {
      result = [...Map.groupBy(rows, (row) => row[group])].map(([value, members]) => ({ [group]: value, 'COUNT(ROWID)': String(members.length) }));
    } else if (count) {
      result = [{ 'COUNT(ROWID)': String(rows.length) }];
    }
    const start = Math.max(Number(from), 1) - 1;
    return result.slice(start, start + Number(limit)).map((row) => ({
      [table]: Object.fromEntries(names.map((name) => {
        if (!(name in row) && name !== 'ROWID' && !tables[table][name]) throw fail(400, 'INVALID_COLUMN', `No column ${name}`);
        return [name, row[name] ?? null];
      })),
    }));
  }

  function run(method, path, body, headers, ids) {
    // The tables are closed to app users, as the README asks.
    if (headers.authorization !== 'Zoho-oauthtoken admin') throw fail(401, 'NO_ACCESS', 'No permission');
    if (method === 'POST' && path === '/query') return select(body.query);
    if (method === 'POST' && path === '/job_scheduling/job') {
      const job = { ...body, job_id: String(nextId++) };
      fake.jobs.push(job);
      setImmediate(() => fake.onJob(job));
      return { job_id: job.job_id };
    }
    const [, table, what, id] = /^\/table\/(\w+)\/(row|column)(?:\/(\d+))?$/.exec(path) || [];
    const rows = fake.rows[table];
    if (!rows) throw fail(404, 'INVALID_ID', `The fake does not know ${method} ${path}`);
    if (method === 'GET' && what === 'column') {
      return Object.entries(tables[table]).map(([column_name, rule]) => ({ column_name, is_unique: Boolean(rule.unique) }));
    }
    if (method === 'POST') {
      return body.map((row) => {
        check(table, row);
        const saved = { ...asText(row), ROWID: String(nextId++) };
        rows.push(saved);
        return saved;
      });
    }
    const find = (rowId) => {
      const row = rows.find((r) => r.ROWID === String(rowId));
      if (!row) throw fail(404, 'INVALID_ID', 'No such row');
      return row;
    };
    if (method === 'PATCH') {
      return body.map((row) => {
        const saved = find(row.ROWID);
        check(table, row, saved);
        return Object.assign(saved, asText(row));
      });
    }
    if (method === 'DELETE' && id) return rows.splice(rows.indexOf(find(id)), 1)[0];
    if (method === 'DELETE' && ids) {
      const gone = rows.filter((row) => ids.includes(row.ROWID));
      if (!gone.length) throw fail(404, 'INVALID_ID', 'No such rows');
      fake.rows[table] = rows.filter((row) => !gone.includes(row));
      return gone;
    }
    throw fail(400, 'BAD_REQUEST', `The fake does not know ${method} ${path}`);
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
    const url = new URL(req.url, 'http://local');
    const path = url.pathname.replace(/^\/baas\/v1\/project\/\w+/, '');
    const call = { method: req.method, path, body };
    fake.calls.push(call);
    const verdict = await fake.intercept(call);
    let status = 200;
    let answer;
    try {
      if (verdict?.status) throw fail(verdict.status, verdict.code, 'Injected failure');
      answer = { status: 'success', data: run(req.method, path, body, req.headers, url.searchParams.get('ids')?.split(',')) };
    } catch (err) {
      status = err.status || 500;
      answer = { status: 'failure', data: { error_code: err.code, message: err.message } };
    }
    if (verdict === 'drop') return req.socket.destroy();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(answer));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // The SDK reads its API address from this variable.
  process.env.X_ZOHO_CATALYST_CONSOLE_URL = `http://127.0.0.1:${server.address().port}`;
  fake.stop = () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
  return fake;
}

// The headers that Catalyst adds to a request, or to the context of a job.
const CATALYST_HEADERS = {
  'x-zc-projectid': '1', 'x-zc-project-key': '1', 'x-zc-environment': 'Development', 'x-zc-project-domain': 'example.test',
  'x-zc-admin-cred-type': 'token', 'x-zc-admin-cred-token': 'admin', 'x-zc-user-type': 'admin',
};

module.exports = { startFakeCatalyst, CATALYST_HEADERS };

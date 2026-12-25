'use strict';
// The only file of this function that talks to Catalyst.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { JobScheduling } = require('@zcatalyst/job-scheduling');

const SUBSCRIPTIONS = 'PushSubscriptions';
const MESSAGES = 'PushMessages';
const DELIVERIES = 'PushDeliveries';
// Without "Is Unique" on these, a subscriber could get a message twice.
const UNIQUE_COLUMNS = [[SUBSCRIPTIONS, 'endpoint_hash'], [MESSAGES, 'message_id'], [DELIVERIES, 'delivery_key']];
const OUTCOMES = ['sending', 'sent', 'expired', 'failed', 'unknown'];
let uniqueColumnsChecked = false;

// Only hashes and message ids go into a query. Refuse everything else instead of escaping it.
function literal(value) {
  if (!/^[a-z0-9-]{1,64}$/.test(value)) throw new Error('Unsafe value for a ZCQL query');
  return `'${value}'`;
}

async function openStore(req) {
  // Admin scope, because visitors have no account and the tables are closed to everyone else.
  // This function is the only guard: it never returns an endpoint or a key of a subscriber.
  const app = await zcAuth.init(req, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const db = new Datastore(app);
  const jobs = new JobScheduling(app);
  const select = async (table, zcql) => (await db.executeZCQLQuery(zcql)).map((row) => row[table]);

  async function findSubscription(hash) {
    return (await select(SUBSCRIPTIONS, `SELECT ROWID, p256dh, auth FROM ${SUBSCRIPTIONS} WHERE endpoint_hash = ${literal(hash)}`))[0];
  }
  async function findMessage(id) {
    const [row] = await select(MESSAGES, `SELECT title, body, url, finished_ms FROM ${MESSAGES} WHERE message_id = ${literal(id)}`);
    // Numbers come back as text.
    return row && { title: row.title, body: row.body, url: row.url, finishedAt: Number(row.finished_ms) };
  }

  return {
    findMessage,

    async assertUniqueColumns() {
      if (uniqueColumnsChecked) return;
      for (const [table, name] of UNIQUE_COLUMNS) {
        const column = (await db.table(table).getAllColumns()).find((c) => c.column_name === name);
        if (!column || String(column.is_unique) !== 'true') throw new Error(`${table}.${name} must exist and have "Is Unique" ticked`);
      }
      uniqueColumnsChecked = true;
    },

    // One row for each browser. Saving the same one again only refreshes its keys.
    async saveSubscription({ endpoint, p256dh, auth, hash, now }) {
      try {
        await db.table(SUBSCRIPTIONS).insertRow({ endpoint_hash: hash, endpoint, p256dh, auth, created_ms: now });
      } catch (err) {
        // Already there, or our own insert worked and its answer got lost. If it is neither, report the error.
        const row = await findSubscription(hash);
        if (!row) throw err;
        if (row.p256dh !== p256dh || row.auth !== auth) await db.table(SUBSCRIPTIONS).updateRow({ ROWID: row.ROWID, p256dh, auth });
      }
    },

    async removeSubscription(hash) {
      const row = await findSubscription(hash);
      if (!row) return;
      await db.table(SUBSCRIPTIONS).deleteRow(String(row.ROWID)).catch((err) => {
        if (err?.statusCode !== 404) throw err; // Gone already, for example because the SDK sent the delete twice.
      });
    },

    async saveMessage({ id, title, body, url, now }) {
      try {
        await db.table(MESSAGES).insertRow({ message_id: id, title, body, url, created_ms: now, finished_ms: 0 });
        return { created: true, saved: { title, body, url, finishedAt: 0 } };
      } catch (err) {
        const saved = await findMessage(id);
        if (!saved) throw err;
        return { created: false, saved };
      }
    },

    // Counted from the rows, so the numbers cannot drift.
    async countDeliveries(id) {
      const counts = {};
      for (const outcome of OUTCOMES) {
        const [row] = await select(DELIVERIES,
          `SELECT COUNT(ROWID) FROM ${DELIVERIES} WHERE message_id = ${literal(id)} AND outcome = ${literal(outcome)}`);
        counts[outcome] = Number(row?.['COUNT(ROWID)'] || 0);
      }
      return counts;
    },

    submitJob: (id) => jobs.JOB.submitJob({
      job_name: 'send_push',
      jobpool_name: process.env.JOB_POOL,
      target_type: 'Function',
      target_name: 'push_sender',
      params: { message_id: id, after: '0', incomplete: 'no' },
      // A failed job runs again after 5 minutes (the docs give this in seconds). It skips everyone who had a turn.
      job_config: { number_of_retries: 2, retry_interval: 300 },
    }),
  };
}

module.exports = { openStore };

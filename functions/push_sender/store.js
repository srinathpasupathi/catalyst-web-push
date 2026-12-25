'use strict';
// The only file of this function that talks to Catalyst.
const { zcAuth } = require('@zcatalyst/auth');
const { Datastore } = require('@zcatalyst/datastore');
const { JobScheduling } = require('@zcatalyst/job-scheduling');

const SUBSCRIPTIONS = 'PushSubscriptions';
const MESSAGES = 'PushMessages';
const DELIVERIES = 'PushDeliveries';

// Everything that goes into a query passes one of these.
function literal(value) {
  if (!/^[a-z0-9.-]{1,100}$/.test(value)) throw new Error('Unsafe value for a ZCQL query');
  return `'${value}'`;
}
function int(value) {
  if (!/^\d{1,19}$/.test(String(value))) throw new Error('Unexpected number for a ZCQL query');
  return String(value);
}

async function openStore(context) {
  // Admin scope, because a job has no signed-in user.
  const app = await zcAuth.init(context, { scope: 'admin' });
  // Always pass the app to the service class, so calls run with the scope you chose.
  const db = new Datastore(app);
  const jobs = new JobScheduling(app);
  const select = async (table, zcql) => (await db.executeZCQLQuery(zcql)).map((row) => row[table]);

  return {
    async getMessage(id) {
      const [row] = await select(MESSAGES,
        `SELECT ROWID, title, body, url, created_ms, finished_ms FROM ${MESSAGES} WHERE message_id = ${literal(id)}`);
      return row && {
        id, rowId: String(row.ROWID), title: row.title, body: row.body, url: row.url,
        createdAt: Number(row.created_ms), finishedAt: Number(row.finished_ms), // numbers come back as text
      };
    },

    // ROWID order is stable but is not the order of subscribing. That is fine here: created_ms fixes who takes part.
    async subscribersAfter(rowId, createdBefore, limit) {
      const rows = await select(SUBSCRIPTIONS,
        `SELECT ROWID, endpoint_hash, endpoint, p256dh, auth FROM ${SUBSCRIPTIONS} ` +
        `WHERE created_ms <= ${int(createdBefore)} AND ROWID > ${int(rowId)} ORDER BY ROWID ASC LIMIT 1, ${int(limit)}`);
      return rows.map((r) => ({ rowId: String(r.ROWID), hash: r.endpoint_hash, endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }));
    },

    // Returns the ROWID of the claim, or null if this subscriber already had a turn.
    async claim({ messageId, hash, token, now }) {
      const key = `${messageId}.${hash}`;
      try {
        const row = await db.table(DELIVERIES).insertRow({
          delivery_key: key, message_id: messageId, claim_token: token, outcome: 'sending', updated_ms: now,
        });
        return String(row.ROWID);
      } catch (err) {
        const [row] = await select(DELIVERIES, `SELECT ROWID, claim_token FROM ${DELIVERIES} WHERE delivery_key = ${literal(key)}`);
        if (!row) throw err;
        // The SDK sends an insert again after a broken connection, so the duplicate can be our own row.
        return row.claim_token === token ? String(row.ROWID) : null;
      }
    },

    saveOutcome: (rowId, outcome, now) => db.table(DELIVERIES).updateRow({ ROWID: rowId, outcome, updated_ms: now }),

    deleteSubscriber: (rowId) => db.table(SUBSCRIPTIONS).deleteRow(rowId).catch((err) => {
      if (err?.statusCode !== 404) throw err; // Someone else was faster.
    }),

    finishMessage: (rowId, now) => db.table(MESSAGES).updateRow({ ROWID: rowId, finished_ms: now }),

    submitNextJob: ({ messageId, after, incomplete }) => jobs.JOB.submitJob({
      job_name: 'send_push',
      jobpool_name: process.env.JOB_POOL,
      target_type: 'Function',
      target_name: 'push_sender',
      params: { message_id: messageId, after, incomplete: incomplete ? 'yes' : 'no' },
      job_config: { number_of_retries: 2, retry_interval: 300 },
    }),
  };
}

module.exports = { openStore };

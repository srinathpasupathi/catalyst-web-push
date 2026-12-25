'use strict';
// The job function: reads the settings, runs the sender and reports the result to Catalyst.
const { createPush, readVapid } = require('./push');
const { openStore } = require('./store');
const { run } = require('./sender');

function createJob({ agent, now = Date.now, log = console, limits } = {}) {
  return async (jobRequest, context) => {
    try {
      // Settings first. If a key is wrong, the job stops before anyone's turn is used up.
      const push = createPush({ vapid: readVapid(process.env), agent });
      const result = await run({
        messageId: jobRequest.getJobParam('message_id'),
        after: jobRequest.getJobParam('after') || '0',
        incomplete: jobRequest.getJobParam('incomplete') === 'yes',
        store: await openStore(context),
        push,
        now,
        log,
        remainingMs: () => remainingMs(context),
        ...limits,
      });
      log.log(`push_sender: ${JSON.stringify(result)}`);
      if (result.ok) context.closeWithSuccess(); else context.closeWithFailure();
    } catch (err) {
      // SDK errors can carry request headers. Log these two fields only.
      log.error(`push_sender failed: ${err?.code || ''} ${err?.message || ''}`);
      context.closeWithFailure();
    }
  };
}

function remainingMs(context) {
  const ms = Number(context.getRemainingExecutionTimeMs());
  if (!Number.isFinite(ms)) throw new Error('Could not read the remaining execution time');
  return ms;
}

module.exports = { createJob };

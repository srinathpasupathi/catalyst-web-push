'use strict';
// Works through the subscribers of one message. No SDK calls and no HTTP in here.
const crypto = require('node:crypto');
const { isAllowedEndpoint } = require('./subscription');

const PAGE = 200; // Subscribers read at a time
const PARALLEL = 5; // Sent at the same time
const RESERVE_MS = 120 * 1000; // Start nothing new with less time than this left. It must cover the waits in deliver().
const MAX_WAIT_MS = 30 * 1000; // The longest Retry-After that is worth waiting for
const REFUSED_TRIES = 3;

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// For Data Store calls that are safe to repeat. Catalyst can answer 429 when many calls overlap.
async function patiently(call, wait) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (err) {
      if (attempt === 3) throw err;
      await wait(attempt * 1000);
    }
  }
}

async function run({ messageId, after, incomplete = false, store, push, now, log, remainingMs, wait = pause, page = PAGE }) {
  const counts = { sent: 0, expired: 0, failed: 0, unknown: 0, skipped: 0, errors: 0 };
  const message = await patiently(() => store.getMessage(messageId), wait);
  if (!message) throw new Error('There is no such message');
  if (message.finishedAt > 0) return { ok: true, ...counts, note: 'already finished' };

  let cursor = after;
  let outOfTime = false;
  for (;;) {
    // Someone who subscribed after the message was written does not get it.
    const queue = await patiently(() => store.subscribersAfter(cursor, message.createdAt, page), wait);
    if (!queue.length) break;
    const next = queue.at(-1).rowId;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (queue.length && !outOfTime) {
        if (remainingMs() < RESERVE_MS) { outOfTime = true; break; }
        const subscriber = queue.shift();
        try {
          counts[await oneSubscriber(subscriber)]++;
        } catch (err) {
          // One bad row must not stop the rest.
          counts.errors++;
          log.error(`subscriber row ${subscriber.rowId}: ${err?.code || ''} ${err?.message || ''}`);
        }
      }
    }));
    // The cursor only moves past pages that are done. The next job skips those who had a turn on this one.
    if (outOfTime) break;
    cursor = next;
  }

  const gaps = incomplete || counts.errors > 0;
  if (outOfTime) {
    // Only go on if this job got somewhere. Otherwise jobs could start each other for ever.
    const progress = cursor !== after || counts.sent + counts.expired + counts.failed + counts.unknown > 0;
    if (!progress) throw new Error('No time to send anything');
    await store.submitNextJob({ messageId, after: cursor, incomplete: gaps });
    return { ok: true, ...counts, note: 'continues in another job' };
  }
  if (gaps) return { ok: false, ...counts, note: 'some subscribers were not reached, send the same request again' };
  await patiently(() => store.finishMessage(message.rowId, now()), wait);
  return { ok: true, ...counts, note: 'finished' };

  async function oneSubscriber(subscriber) {
    // The turn is taken BEFORE the message is sent, by an insert into a unique column. Whoever finds the row
    // there does not send. If this job dies after the insert, the subscriber misses the message: that is the
    // price for never sending it twice.
    const token = crypto.randomUUID();
    const claimId = await patiently(() => store.claim({ messageId, hash: subscriber.hash, token, now: now() }), wait);
    if (!claimId) return 'skipped';

    const outcome = await deliver(subscriber);
    // The push service says this subscription no longer exists.
    if (outcome === 'expired') await patiently(() => store.deleteSubscriber(subscriber.rowId), wait);
    await patiently(() => store.saveOutcome(claimId, outcome, now()), wait);
    return outcome;
  }

  async function deliver(subscriber) {
    // Checked again right before the call, because rows can also come from an older version or the console.
    if (!isAllowedEndpoint(subscriber.endpoint)) return 'failed';
    for (let attempt = 1; ; attempt++) {
      const { status, retryAfterMs } = await push(subscriber, message);
      if (status >= 200 && status < 300) return 'sent';
      if (status === 404 || status === 410) return 'expired';
      // No answer. The message may have arrived, so it is not sent again.
      if (!status) return 'unknown';
      // 429 is the only answer that is repeated: the push service said it did not take the message.
      if (status !== 429 || attempt === REFUSED_TRIES || retryAfterMs > MAX_WAIT_MS) {
        log.error(`push service answered ${status} for subscriber row ${subscriber.rowId}`);
        return 'failed';
      }
      await wait(retryAfterMs);
    }
  }
}

module.exports = { run, RESERVE_MS };

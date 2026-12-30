import { withTransaction } from './db.js';

/** Every kind of background work. The worker has one handler for each. */
export const TOPICS = Object.freeze({
  ORDER_CONFIRMED: 'order.confirmed',
  REFUND_REQUESTED: 'refund.requested',
  PAYMENT_CHECK: 'payment.check',
  WEBHOOK_RETRY: 'webhook.retry',
});

const BATCH = 10; // the most SQS accepts in one call

/**
 * Records work to do later. Pass the transaction that makes the change.
 * @param {{ query: Function }} tx
 * @param {string} topic
 * @param {object[]} payloads one message each
 */
export async function enqueue(tx, topic, payloads, { delaySeconds = 0 } = {}) {
  await tx.query(
    `INSERT INTO outbox (topic, payload, delay_seconds)
     SELECT $1, p, $3 FROM unnest($2::jsonb[]) WITH ORDINALITY AS x (p, n) ORDER BY n`,
    [topic, payloads.map((p) => JSON.stringify(p)), delaySeconds],
  );
}

/**
 * Moves waiting messages to the queue. SKIP LOCKED lets several API processes do
 * this at once without sending the same row. If we stop after sending but before
 * the commit, the message is sent again later: possibly twice, never lost.
 * @param {import('pg').Pool} pool
 * @param {{ send: (messages: { id: string, body: string, delaySeconds: number }[], tx: object) => Promise<string[]> }} queue
 *   send returns the IDs the queue accepted
 * @returns {Promise<number>} how many were sent
 */
export async function relayOutbox(pool, queue) {
  let total = 0;
  for (;;) {
    const { found, sent } = await withTransaction(pool, async (tx) => {
      const { rows } = await tx.query(
        `SELECT id, topic, payload, delay_seconds AS "delaySeconds" FROM outbox
         WHERE published_at IS NULL ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [BATCH],
      );
      if (rows.length === 0) return { found: 0, sent: 0 };
      const accepted = await queue.send(
        rows.map((r) => ({
          id: r.id,
          body: JSON.stringify({ topic: r.topic, payload: r.payload }),
          delaySeconds: r.delaySeconds,
        })),
        tx, // only the Postgres queue uses it
      );
      await tx.query('UPDATE outbox SET published_at = clock_timestamp() WHERE id = ANY($1::bigint[])', [accepted]);
      return { found: rows.length, sent: accepted.length };
    });
    total += sent;
    if (sent < found) throw new Error(`The queue refused ${found - sent} messages`);
    if (found < BATCH) return total;
  }
}

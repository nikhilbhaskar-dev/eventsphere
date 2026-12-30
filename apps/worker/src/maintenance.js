import {
  checkOrderPayment,
  expireLapsedOrders,
  findStuckRefunds,
  findSubmittedRefunds,
  findUnprocessedWebhooks,
  findUnsureOrders,
  processWebhook,
  relayOutbox,
  sendRefund,
  settleRefund,
} from '@eventsphere/api';

/**
 * A safety net that runs on a timer. Messages normally do this work. This finds
 * what slipped through, and deletes old rows. Safe to run twice at once.
 */
export async function runMaintenance({ pool, provider, queue }) {
  let count = 0;
  /** One broken item must not stop the rest. */
  async function step(name, find, work = async () => {}) {
    try {
      const items = await find();
      for (const item of Array.isArray(items) ? items : []) {
        count += 1;
        await work(item).catch((err) => console.error(`Maintenance, ${name}:`, err.message));
      }
    } catch (err) {
      console.error(`Maintenance, ${name}:`, err.message);
    }
  }

  await step('webhooks', () => findUnprocessedWebhooks(pool, provider.name, 100), (id) => processWebhook(pool, provider, id));
  await step('payments', () => findUnsureOrders(pool, provider.name), ({ id }) => checkOrderPayment(pool, provider, id));
  await step('stuck refunds', () => findStuckRefunds(pool, provider.name), ({ id }) => sendRefund(pool, provider, id));
  await step('submitted refunds', () => findSubmittedRefunds(pool, provider.name), async ({ id, providerRefundId }) => {
    await pool.query('UPDATE refunds SET last_attempt_at = clock_timestamp() WHERE id = $1', [id]);
    await settleRefund(pool, await provider.fetchRefund(providerRefundId));
  });
  await step('outbox', () => relayOutbox(pool, queue)); // last of the real work, so it sends what the steps above added
  await step('expired holds', () => expireLapsedOrders(pool));
  await step('old rows', async () => {
    await pool.query("DELETE FROM idempotency_keys WHERE created_at < now() - interval '1 day'");
    await pool.query('DELETE FROM sessions WHERE expires_at < now()');
    await pool.query("DELETE FROM outbox WHERE published_at < now() - interval '7 days'");
  });
  return count;
}

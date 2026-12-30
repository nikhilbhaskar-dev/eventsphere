import { applyPayment, settleRefund } from './service.js';

const MAX_ATTEMPTS = 10;

/**
 * Saves an event once, however often it is delivered.
 * @param {import('./providers/interface.js').ProviderEvent} event
 * @returns {Promise<{ id: string, done: boolean }>}
 */
export async function saveWebhook(pool, providerName, { eventId, type, payload }) {
  // The no-op update makes RETURNING work for an event we already have.
  const { rows } = await pool.query(
    `INSERT INTO webhook_events (provider, provider_event_id, type, payload) VALUES ($1, $2, $3, $4)
     ON CONFLICT (provider, provider_event_id) DO UPDATE SET type = webhook_events.type
     RETURNING id, processed_at IS NOT NULL AS done`,
    [providerName, eventId, type, JSON.stringify(payload)],
  );
  return rows[0];
}

/**
 * Acts on a saved event. On failure the reason is recorded and the error is
 * thrown, so the caller can arrange another try.
 */
export async function processWebhook(pool, provider, id) {
  try {
    const { rows } = await pool.query('SELECT type, payload FROM webhook_events WHERE id = $1 AND processed_at IS NULL', [id]);
    if (!rows[0]) return;
    const { payment, refund } = provider.parseEvent(rows[0].payload);
    let result = 'ignored';
    if (payment) result = await applyPayment(pool, provider.name, payment);
    if (refund) result = await settleRefund(pool, refund);
    if (result.startsWith('unknown')) console.warn(`Webhook ${rows[0].type}: ${result}`);
    await pool.query('UPDATE webhook_events SET processed_at = now(), attempts = attempts + 1 WHERE id = $1', [id]);
  } catch (err) {
    await pool
      .query('UPDATE webhook_events SET attempts = attempts + 1, last_error = $2 WHERE id = $1', [id, err.message])
      .catch(() => {});
    throw err;
  }
}

export async function findUnprocessedWebhooks(pool, providerName, limit) {
  const { rows } = await pool.query(
    `SELECT id FROM webhook_events WHERE processed_at IS NULL AND provider = $1 AND attempts < $2
     ORDER BY received_at LIMIT $3`,
    [providerName, MAX_ATTEMPTS, limit],
  );
  return rows.map((r) => r.id);
}

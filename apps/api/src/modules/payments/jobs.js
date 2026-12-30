/*
 * Finds work that messages should have finished but did not, for example because
 * the queue was down. The worker's maintenance job runs these.
 */
const BATCH = 100;

/**
 * Orders where a payment was started but never reported. The wait doubles each
 * time (1, 2, 4 minutes and so on), and stops after 5 days.
 */
export async function findUnsureOrders(pool, providerName) {
  const { rows } = await pool.query(
    `SELECT id FROM orders
     WHERE payment_provider = $1 AND status IN ('payment_pending', 'expired', 'released')
       AND checkout_at > now() - interval '5 days'
       AND COALESCE(payment_checked_at, checkout_at)
           + GREATEST(interval '1 minute', payment_checked_at - checkout_at) <= now()
     ORDER BY checkout_at LIMIT $2`,
    [providerName, BATCH],
  );
  return rows;
}

/** Refunds that no message has moved for 15 minutes. */
export async function findStuckRefunds(pool, providerName) {
  const { rows } = await pool.query(
    `SELECT r.id FROM refunds r JOIN payments p ON p.id = r.payment_id
     WHERE p.provider = $1 AND r.status = 'requested'
       AND COALESCE(r.last_attempt_at, r.created_at) < now() - interval '15 minutes'
     ORDER BY r.created_at LIMIT $2`,
    [providerName, BATCH],
  );
  return rows;
}

/** Accepted refunds whose final webhook never came. The wait doubles here too. */
export async function findSubmittedRefunds(pool, providerName) {
  const { rows } = await pool.query(
    `SELECT r.id, r.provider_refund_id AS "providerRefundId" FROM refunds r JOIN payments p ON p.id = r.payment_id
     WHERE p.provider = $1 AND r.status = 'submitted'
       AND r.last_attempt_at + GREATEST(interval '10 minutes', r.last_attempt_at - r.created_at) <= now()
     ORDER BY r.last_attempt_at LIMIT $2`,
    [providerName, BATCH],
  );
  return rows;
}

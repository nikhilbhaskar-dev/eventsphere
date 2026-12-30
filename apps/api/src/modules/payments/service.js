import { canTransition, LIMITS } from '@eventsphere/shared';
import { withTransaction } from '../../db.js';
import { ApiError, notFound } from '../../errors.js';
import { enqueue, TOPICS } from '../../outbox.js';
import { confirmOrder, freeSeats, lockOrder, transitionOrder } from '../booking/service.js';
import { voidTickets } from '../tickets/service.js';
import { ProviderError } from './providers/interface.js';

/** @typedef {import('./providers/interface.js').PaymentProvider} PaymentProvider */

const CURRENCY = 'INR';
/** The rush simulator's provider. It works only on demo events, and never reaches the worker. */
const SIMULATED = 'simulated';

// --- Checkout ---

async function readCheckout(db, provider, orderId, userId) {
  const { rows } = await db.query(
    `SELECT id, status, total_paise AS "amountPaise", payment_provider AS "provider",
            provider_order_id AS "providerOrderId",
            hold_expires_at > clock_timestamp() AS live,
            hold_expires_at > clock_timestamp() + make_interval(secs => $3) AS "timeToPay",
            (SELECT is_demo FROM events e WHERE e.id = event_id) AS "isDemo"
     FROM orders WHERE id = $1 AND user_id = $2`,
    [orderId, userId, LIMITS.MIN_CHECKOUT_SECONDS],
  );
  // Pretend money can only ever pay for a demo order.
  if (!rows[0] || rows[0].isDemo !== (provider.name === SIMULATED)) throw notFound('Order');
  return rows[0];
}

/**
 * Gets the provider's order for this order, creating it the first time. The
 * network call happens outside any transaction, so a slow reply holds no locks.
 * If two calls race, one unused provider order is left over. Nobody can pay it,
 * because only the saved one is ever shown.
 * @param {PaymentProvider} provider
 */
export async function prepareCheckout(pool, provider, orderId, userId) {
  const order = await readCheckout(pool, provider, orderId, userId);
  if (order.status === 'payment_pending' && order.live) return order.providerOrderId;
  if (order.status !== 'held' && order.status !== 'payment_pending') {
    throw new ApiError(409, 'INVALID_TRANSITION', 'This order can no longer be paid');
  }
  if (!order.live) throw new ApiError(409, 'HOLD_EXPIRED', 'The hold ended. Choose your seats again.');
  if (!order.timeToPay) {
    throw new ApiError(409, 'HOLD_ENDING', 'Less than a minute is left. Release the seats and hold them again.');
  }
  try {
    return await provider.createOrder({ orderId, amountPaise: order.amountPaise });
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    console.error('Could not start a payment:', err.message);
    throw new ApiError(502, 'PAYMENT_UNAVAILABLE', 'The payment service is not responding. Your seats are still held, so try again.');
  }
}

/** Saves the provider's order and returns what the browser needs to open the payment window. */
export async function saveCheckout(tx, provider, { orderId, userId, providerOrderId }) {
  const { rowCount } = await tx.query(
    `UPDATE orders SET status = 'payment_pending', payment_provider = $3, provider_order_id = $4,
            checkout_at = clock_timestamp()
     WHERE id = $1 AND user_id = $2 AND status = 'held' AND hold_expires_at > clock_timestamp()`,
    [orderId, userId, provider.name, providerOrderId],
  );
  // In case neither the browser nor a webhook tells us what happened.
  if (rowCount === 1 && provider.name !== SIMULATED) {
    await enqueue(tx, TOPICS.PAYMENT_CHECK, [{ orderId }], { delaySeconds: LIMITS.PAYMENT_CHECK_MINUTES * 60 });
  }
  const order = await readCheckout(tx, provider, orderId, userId);
  // Another request may have saved first. Then its provider order is the one to use.
  if (rowCount === 0 && !(order.status === 'payment_pending' && order.live && order.provider === provider.name)) {
    throw new ApiError(409, 'HOLD_EXPIRED', 'The hold ended. Choose your seats again.');
  }
  return {
    provider: provider.name,
    providerOrderId: order.providerOrderId,
    amountPaise: order.amountPaise,
    currency: CURRENCY,
    ...provider.publicDetails(),
  };
}

// --- Payments ---

/** Records refunds, and the messages that send them. */
async function requestRefunds(tx, paymentIds, reason) {
  const { rows } = await tx.query(
    `INSERT INTO refunds (payment_id, amount_paise, reason)
     SELECT id, amount_paise, $2 FROM payments WHERE id = ANY($1)
     RETURNING id, (SELECT provider FROM payments p WHERE p.id = payment_id)`,
    [paymentIds, reason],
  );
  await enqueue(tx, TOPICS.REFUND_REQUESTED, rows.filter((r) => r.provider !== SIMULATED).map((r) => ({ refundId: r.id })));
}

/**
 * The only way money turns into seats. The browser's callback, webhooks and the
 * reconciliation job all end up here, in any order and any number of times.
 *
 * Either the order is confirmed, or a refund is recorded. Both are saved in the
 * same transaction as the payment, so money can never be recorded and forgotten.
 *
 * @param {import('pg').Pool} pool
 * @param {string} providerName
 * @param {import('./providers/interface.js').ProviderPayment} payment
 *   from the provider itself, never from the browser
 * @returns {Promise<'confirmed' | 'refunding' | 'duplicate' | 'not_captured' | 'unknown_order'>}
 */
export async function applyPayment(pool, providerName, payment) {
  if (!payment.captured) return 'not_captured';
  return withTransaction(pool, async (tx) => {
    const { rows: found } = await tx.query(
      'SELECT id FROM orders WHERE payment_provider = $1 AND provider_order_id = $2',
      [providerName, payment.providerOrderId],
    );
    if (!found[0]) return 'unknown_order';
    const orderId = found[0].id;

    // With the order locked, two reports of one payment take turns.
    const order = await lockOrder(tx, orderId);
    const seen = await tx.query('SELECT 1 FROM payments WHERE provider = $1 AND provider_payment_id = $2', [
      providerName,
      payment.paymentId,
    ]);
    if (seen.rowCount > 0) return 'duplicate';

    const amountIsRight = payment.amountPaise === order.totalPaise && payment.currency === CURRENCY;
    const sale = amountIsRight ? await confirmOrder(tx, orderId) : { confirmed: false, reason: 'wrong_amount' };

    const { rows } = await tx.query(
      `INSERT INTO payments (order_id, provider, provider_payment_id, amount_paise, currency, applied)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [orderId, providerName, payment.paymentId, payment.amountPaise, payment.currency, sale.confirmed],
    );
    if (sale.confirmed) {
      // Saved with the sale, so a confirmed order always gets its tickets.
      if (providerName !== SIMULATED) await enqueue(tx, TOPICS.ORDER_CONFIRMED, [{ orderId }]);
      return 'confirmed';
    }

    await requestRefunds(tx, [rows[0].id], sale.reason);
    // A second payment for a confirmed order goes back without touching the order.
    if (amountIsRight && canTransition(order.status, 'refund_pending') && order.status !== 'confirmed') {
      await transitionOrder(tx, orderId, order.status, 'refund_pending', sale.reason);
      await freeSeats(tx, [orderId]);
    }
    return 'refunding';
  });
}

/**
 * The browser says the payment worked. That is only a hint: the signature is
 * checked, and then the provider is asked directly.
 */
export async function verifyPayment(pool, provider, { orderId, userId, paymentId, signature }) {
  const { providerOrderId } = await readCheckout(pool, provider, orderId, userId);
  if (!providerOrderId || !provider.isValidCheckout({ providerOrderId, paymentId, signature })) {
    throw new ApiError(400, 'PAYMENT_NOT_VERIFIED', 'This payment could not be verified');
  }
  try {
    const payment = await provider.fetchPayment(paymentId);
    if (payment.providerOrderId !== providerOrderId) {
      throw new ApiError(400, 'PAYMENT_NOT_VERIFIED', 'This payment belongs to a different order');
    }
    return await applyPayment(pool, provider.name, payment);
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    // The webhook or the reconciliation job will finish this.
    console.error('Could not check a payment yet:', err.message);
    return 'not_captured';
  }
}

/** Asks the provider whether an order was paid, for when nobody told us. */
export async function checkOrderPayment(pool, provider, orderId) {
  const { rows } = await pool.query(
    `UPDATE orders SET payment_checked_at = clock_timestamp()
     WHERE id = $1 AND payment_provider = $2 AND status IN ('payment_pending', 'expired', 'released')
     RETURNING provider_order_id AS "providerOrderId"`,
    [orderId, provider.name],
  );
  if (!rows[0]) return; // already settled
  for (const payment of await provider.listPayments(rows[0].providerOrderId)) {
    await applyPayment(pool, provider.name, payment);
  }
}

// --- Cancellation ---

/** The buyer cancels a confirmed order. Seats, tickets, order and refund change together. */
export async function cancelOrder(tx, { orderId, userId }) {
  const owned = await tx.query('SELECT 1 FROM orders WHERE id = $1 AND user_id = $2', [orderId, userId]);
  if (owned.rowCount === 0) throw notFound('Order');
  const order = await lockOrder(tx, orderId);
  if (order.status !== 'confirmed') {
    throw new ApiError(409, 'INVALID_TRANSITION', 'Only a confirmed order can be cancelled');
  }
  if (!order.event.canCancel) {
    throw new ApiError(409, 'TOO_LATE_TO_CANCEL', `Orders can be cancelled until ${LIMITS.CANCEL_HOURS_BEFORE} hours before the event`);
  }
  await voidTickets(tx, [orderId]);
  await refundConfirmed(tx, [orderId], 'cancelled_by_buyer');
}

/** The orders must be locked and confirmed. */
async function refundConfirmed(tx, orderIds, reason) {
  await tx.query("UPDATE orders SET status = 'refund_pending', closed_reason = $2 WHERE id = ANY($1)", [orderIds, reason]);
  await freeSeats(tx, orderIds);
  const { rows } = await tx.query('SELECT id FROM payments WHERE order_id = ANY($1) AND applied', [orderIds]);
  await requestRefunds(tx, rows.map((p) => p.id), reason);
}

/**
 * The organizer cancelled the event: unpaid orders end, and paid ones are
 * refunded. The caller holds the event's row lock, so no order can change meanwhile.
 */
export async function closeEventOrders(tx, eventId) {
  const { rows } = await tx.query(
    `SELECT id, status FROM orders WHERE event_id = $1 AND status IN ('held', 'payment_pending', 'confirmed')
     ORDER BY id FOR UPDATE`,
    [eventId],
  );
  const paid = rows.filter((o) => o.status === 'confirmed').map((o) => o.id);
  const unpaid = rows.filter((o) => o.status !== 'confirmed').map((o) => o.id);
  await freeSeats(tx, rows.map((o) => o.id));
  await tx.query("UPDATE orders SET status = 'released', closed_reason = 'event_cancelled' WHERE id = ANY($1)", [unpaid]);
  await voidTickets(tx, paid, { evenIfUsed: true });
  await refundConfirmed(tx, paid, 'event_cancelled');
}

// --- Refunds ---

const refundKey = (refund) => `${refund.id}-${refund.tryNumber}`;

/**
 * Sends one recorded refund to the provider. If the reply is lost, the next try
 * uses the same key, so the provider returns the same refund instead of a new one.
 * @param {PaymentProvider} provider
 * @throws {ProviderError} if it should be tried again later
 */
export async function sendRefund(pool, provider, refundId) {
  // Claims the refund for 30 seconds, so two workers do not send it at once.
  const { rows } = await pool.query(
    `UPDATE refunds r SET last_attempt_at = clock_timestamp() FROM payments p
     WHERE r.id = $1 AND p.id = r.payment_id AND p.provider = $2 AND r.status = 'requested'
       AND (r.last_attempt_at IS NULL OR r.last_attempt_at < clock_timestamp() - interval '30 seconds')
     RETURNING r.id, r.try_number AS "tryNumber", r.amount_paise AS "amountPaise",
               p.provider_payment_id AS "paymentId"`,
    [refundId, provider.name],
  );
  const refund = rows[0];
  if (!refund) return;
  const key = refundKey(refund);
  let result;
  try {
    result = await provider.createRefund({ refundKey: key, paymentId: refund.paymentId, amountPaise: refund.amountPaise });
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    console.error(`Refund ${refund.id} was not accepted:`, err.message);
    await pool.query("UPDATE refunds SET last_error = $2 WHERE id = $1 AND status = 'requested'", [refund.id, err.message]);
    if (err.retryable) throw err;
    await settleRefund(pool, { refundKey: key, providerRefundId: null, status: 'failed' });
    return;
  }
  await settleRefund(pool, { ...result, refundKey: key });
}

/**
 * Records what the provider says about a refund. Final answers never change, so a
 * late or repeated message has no effect.
 * @param {import('./providers/interface.js').ProviderRefund} update
 */
export function settleRefund(pool, { refundKey: key, providerRefundId, status }) {
  return withTransaction(pool, async (tx) => {
    // The key includes the try number, so news about an old try cannot touch a new one.
    const { rows: found } = await tx.query(
      `SELECT r.id, p.order_id AS "orderId" FROM refunds r JOIN payments p ON p.id = r.payment_id
       WHERE r.id::text || '-' || r.try_number = $1 OR r.provider_refund_id = $2`,
      [key, providerRefundId],
    );
    if (!found[0]) return 'unknown_refund';
    const { id, orderId } = found[0];
    const order = await lockOrder(tx, orderId);
    const { rowCount } = await tx.query(
      `UPDATE refunds SET status = $2, provider_refund_id = COALESCE($3, provider_refund_id)
       WHERE id = $1 AND (status = 'requested' OR (status = 'submitted' AND $2 <> 'submitted'))`,
      [id, status, providerRefundId],
    );
    if (rowCount === 0) return 'duplicate';
    if (order.status !== 'refund_pending') return 'settled'; // an extra payment on a confirmed order

    if (status === 'failed') {
      await transitionOrder(tx, orderId, 'refund_pending', 'refund_failed');
    } else if (status === 'processed') {
      const { rows } = await tx.query(
        `SELECT bool_and(r.status = 'processed') AS "allDone"
         FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1`,
        [orderId],
      );
      if (rows[0].allDone) await transitionOrder(tx, orderId, 'refund_pending', 'refunded');
    }
    return 'settled';
  });
}

/** A person decided to try a failed refund again. A new key makes it a new request. */
export function retryRefund(pool, refundId) {
  return withTransaction(pool, async (tx) => {
    const { rows } = await tx.query(
      'SELECT p.order_id AS "orderId" FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE r.id = $1',
      [refundId],
    );
    if (!rows[0]) throw notFound('Refund');
    const order = await lockOrder(tx, rows[0].orderId);
    const { rowCount } = await tx.query(
      `UPDATE refunds SET status = 'requested', try_number = try_number + 1,
              provider_refund_id = NULL, last_attempt_at = NULL
       WHERE id = $1 AND status = 'failed'`,
      [refundId],
    );
    if (rowCount === 0) throw new ApiError(409, 'INVALID_TRANSITION', 'Only a failed refund can be retried');
    await enqueue(tx, TOPICS.REFUND_REQUESTED, [{ refundId }]);
    if (order.status === 'refund_failed') await transitionOrder(tx, order.id, 'refund_failed', 'refund_pending');
  });
}

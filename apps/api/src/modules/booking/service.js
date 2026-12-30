import { canTransition, LIMITS } from '@eventsphere/shared';
import { withTransaction } from '../../db.js';
import { ApiError, notFound } from '../../errors.js';

/*
 * LOCK ORDER. Every transaction here takes the locks it needs in this order:
 *   event (shared), then user-and-event, then order, then seats by ascending ID,
 *   then tickets, payments and refunds.
 * Two transactions can then wait for each other in one direction only, so they
 * cannot deadlock.
 *
 * TIME. Checks use clock_timestamp(), the time right now. now() is the time the
 * transaction began, which is out of date after waiting for a lock.
 */

/** A seat nobody has a claim on. Expired holds count, so no cleanup job is needed. */
const SEAT_IS_FREE = `(s.state = 'available' OR (s.state = 'held' AND s.hold_expires_at <= clock_timestamp()))`;

/** Shared: buyers do not block each other, but cancelling the event waits for them. */
async function lockEvent(tx, eventId) {
  const { rows } = await tx.query(
    `SELECT status, max_seats_per_user AS "maxSeats", is_demo AS "isDemo",
            sale_starts_at <= clock_timestamp() AS "saleOpen",
            starts_at <= clock_timestamp() AS "started",
            starts_at - make_interval(hours => $2) > clock_timestamp() AS "canCancel"
     FROM events WHERE id = $1 FOR SHARE`,
    [eventId, LIMITS.CANCEL_HOURS_BEFORE],
  );
  return rows[0];
}

/** Makes one user's requests for one event take turns, so the seat limit holds. */
async function lockUserForEvent(tx, userId, eventId) {
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`${userId}:${eventId}`]);
}

/** ORDER BY id is what makes this safe from deadlocks. Seat IDs never change. */
async function lockSeats(tx, seatIds) {
  await tx.query('SELECT 1 FROM seats WHERE id = ANY($1) ORDER BY id FOR UPDATE', [seatIds]);
}

async function countUserSeats(tx, userId, eventId) {
  const { rows } = await tx.query(
    `SELECT count(*)::int AS n FROM orders o JOIN order_seats os ON os.order_id = o.id
     WHERE o.user_id = $1 AND o.event_id = $2
       AND (o.status = 'confirmed'
         OR (o.status IN ('held', 'payment_pending') AND o.hold_expires_at > clock_timestamp()))`,
    [userId, eventId],
  );
  return rows[0].n;
}

const seatsUnavailable = (seatIds) =>
  new ApiError(409, 'SEATS_UNAVAILABLE', 'Someone else got there first. Choose different seats.', { seatIds });

/**
 * Turns away most losing buyers with one cheap read and no locks. It can be out of
 * date, so holdSeats decides. Skips the user's own seats, so that a retry of a
 * successful request reaches its saved response instead of failing here.
 */
export async function rejectTakenSeats(db, { userId, eventId, seatIds }) {
  const { rows } = await db.query(
    `SELECT s.id FROM seats s JOIN orders o ON o.id = s.order_id
     WHERE s.event_id = $1 AND s.id = ANY($2) AND NOT ${SEAT_IS_FREE} AND o.user_id <> $3
     ORDER BY s.id`,
    [eventId, seatIds, userId],
  );
  if (rows.length > 0) throw seatsUnavailable(rows.map((r) => r.id));
}

/**
 * Holds every requested seat, or none of them. Must run inside a transaction.
 * @param {import('pg').PoolClient} tx
 * @param {{ userId: string, eventId: string, seatIds: number[], isDemo?: boolean }} request
 *   isDemo is set only by the rush simulator. Its events and real ones never mix.
 */
export async function holdSeats(tx, { userId, eventId, seatIds, isDemo = false }) {
  const event = await lockEvent(tx, eventId);
  if (!event || event.status === 'draft' || event.isDemo !== isDemo) throw notFound('Event');
  if (event.status === 'cancelled') throw new ApiError(409, 'EVENT_CANCELLED', 'This event was cancelled');
  if (event.started) throw new ApiError(409, 'SALE_ENDED', 'Sales ended when the event started');
  if (!event.saleOpen) throw new ApiError(403, 'SALE_NOT_OPEN', 'Sales are not open yet');

  await lockUserForEvent(tx, userId, eventId);
  const alreadyHas = await countUserSeats(tx, userId, eventId);
  if (alreadyHas + seatIds.length > event.maxSeats) {
    throw new ApiError(409, 'SEAT_LIMIT', `You can have at most ${event.maxSeats} seats for this event`, {
      maxSeats: event.maxSeats,
      alreadyHas,
    });
  }

  await lockSeats(tx, seatIds);
  // Read only after the locks are ours: nobody can change these seats now.
  const { rows: seats } = await tx.query(
    `SELECT s.id, t.price_paise AS "pricePaise", ${SEAT_IS_FREE} AS free
     FROM seats s JOIN price_tiers t ON t.id = s.tier_id
     WHERE s.event_id = $1 AND s.id = ANY($2) ORDER BY s.id`,
    [eventId, seatIds],
  );
  if (seats.length !== seatIds.length) throw notFound('Seat');
  const taken = seats.filter((s) => !s.free).map((s) => s.id);
  if (taken.length > 0) throw seatsUnavailable(taken);

  const totalPaise = seats.reduce((sum, s) => sum + s.pricePaise, 0);
  const { rows } = await tx.query(
    `INSERT INTO orders (user_id, event_id, total_paise, hold_expires_at)
     VALUES ($1, $2, $3, clock_timestamp() + make_interval(mins => $4))
     RETURNING id, event_id AS "eventId", status, total_paise AS "totalPaise", hold_expires_at AS "holdExpiresAt"`,
    [userId, eventId, totalPaise, LIMITS.HOLD_MINUTES],
  );
  const order = rows[0];
  await tx.query(
    `INSERT INTO order_seats (order_id, seat_id, price_paise)
     SELECT $1, * FROM unnest($2::int[], $3::int[])`,
    [order.id, seats.map((s) => s.id), seats.map((s) => s.pricePaise)],
  );
  await tx.query(
    `UPDATE seats s SET state = 'held', order_id = o.id, hold_expires_at = o.hold_expires_at
     FROM orders o WHERE o.id = $1 AND s.id = ANY($2)`,
    [order.id, seatIds],
  );
  return order;
}

/**
 * Moves an order along the state machine. The old status is part of the WHERE, so
 * a request based on an out-of-date status changes nothing and fails.
 */
export async function transitionOrder(tx, orderId, from, to, reason = null) {
  const { rowCount } = canTransition(from, to)
    ? await tx.query(
        'UPDATE orders SET status = $3, closed_reason = COALESCE($4, closed_reason) WHERE id = $1 AND status = $2',
        [orderId, from, to, reason],
      )
    : { rowCount: 0 };
  if (rowCount === 0) {
    throw new ApiError(409, 'INVALID_TRANSITION', `An order cannot go from ${from} to ${to}`);
  }
}

/**
 * Puts these orders' seats back on sale, whether held or sold. Seats that someone
 * else took over point at the other order, so they are left alone.
 */
export async function freeSeats(tx, orderIds) {
  const { rows } = await tx.query(
    'SELECT id FROM seats WHERE order_id = ANY($1) ORDER BY id FOR UPDATE',
    [orderIds],
  );
  await tx.query(
    'UPDATE order_seats SET released_at = clock_timestamp() WHERE order_id = ANY($1) AND sold_at IS NOT NULL AND released_at IS NULL',
    [orderIds],
  );
  await tx.query(
    `UPDATE seats SET state = 'available', order_id = NULL, hold_expires_at = NULL
     WHERE id = ANY($1)`,
    [rows.map((r) => r.id)],
  );
}

/** The buyer gives up a hold. Doing it twice is fine. */
export function releaseOrder(pool, orderId, userId) {
  return withTransaction(pool, async (tx) => {
    const { rows } = await tx.query(
      `SELECT status, hold_expires_at <= clock_timestamp() AS lapsed
       FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [orderId, userId],
    );
    const order = rows[0];
    if (!order) throw notFound('Order');
    if (order.status === 'released') return;
    if (order.lapsed && ['held', 'payment_pending', 'expired'].includes(order.status)) {
      throw new ApiError(409, 'HOLD_EXPIRED', 'This hold already ended, so the seats are free');
    }
    await transitionOrder(tx, orderId, order.status, 'released', 'released_by_buyer');
    await freeSeats(tx, [orderId]);
  });
}

/**
 * Takes the event, user and order locks, in that order, and returns the order.
 * Taking them again later in the same transaction is harmless.
 */
export async function lockOrder(tx, orderId) {
  // These two never change, so they can be read before taking locks in order.
  const { rows: ids } = await tx.query(
    'SELECT user_id AS "userId", event_id AS "eventId" FROM orders WHERE id = $1',
    [orderId],
  );
  if (!ids[0]) throw notFound('Order');
  const { userId, eventId } = ids[0];
  const event = await lockEvent(tx, eventId);
  await lockUserForEvent(tx, userId, eventId);
  const { rows } = await tx.query(
    `SELECT id, status, total_paise AS "totalPaise", hold_expires_at > clock_timestamp() AS live
     FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  return { ...rows[0], userId, eventId, event };
}

/**
 * Sells an order's seats. Only applyPayment calls this, after the server has
 * verified a payment. There is deliberately no public route to it.
 *
 * A late payment still succeeds if every seat is still this order's, or free.
 * Otherwise nothing is sold and the reason says why, so the caller can refund.
 *
 * @param {import('pg').PoolClient} tx
 * @param {string} orderId
 * @returns {Promise<{ confirmed: true } | { confirmed: false, reason:
 *   'already_confirmed' | 'already_refunding' | 'released' | 'event_closed' | 'seat_limit' | 'seats_taken' }>}
 */
export async function confirmOrder(tx, orderId) {
  const order = await lockOrder(tx, orderId);
  const { userId, eventId, event } = order;
  const refuse = (reason) => ({ confirmed: false, reason });

  if (order.status === 'confirmed') return refuse('already_confirmed');
  if (['refund_pending', 'refunded', 'refund_failed'].includes(order.status)) return refuse('already_refunding');
  if (order.status === 'released') return refuse('released');
  if (event.status !== 'published' || event.started) return refuse('event_closed');

  const { rows: orderSeats } = await tx.query('SELECT seat_id AS id FROM order_seats WHERE order_id = $1', [orderId]);
  const seatIds = orderSeats.map((s) => s.id);

  // After expiry the buyer may have booked other seats. A live hold is already counted.
  const live = order.live && order.status !== 'expired';
  if (!live && (await countUserSeats(tx, userId, eventId)) + seatIds.length > event.maxSeats) {
    return refuse('seat_limit');
  }

  await lockSeats(tx, seatIds);
  const { rows: sellable } = await tx.query(
    `SELECT s.id FROM seats s
     WHERE s.id = ANY($1) AND ((s.state = 'held' AND s.order_id = $2) OR ${SEAT_IS_FREE})`,
    [seatIds, orderId],
  );
  if (sellable.length !== seatIds.length) return refuse('seats_taken');

  await transitionOrder(tx, orderId, order.status, 'confirmed');
  await tx.query(
    `UPDATE seats SET state = 'sold', order_id = $2, hold_expires_at = NULL WHERE id = ANY($1)`,
    [seatIds, orderId],
  );
  await tx.query('UPDATE order_seats SET sold_at = clock_timestamp() WHERE order_id = $1', [orderId]);
  return { confirmed: true };
}

/**
 * Tidies up holds that ended. Everything already treats them as over, so this only
 * keeps the tables clean. Waits a minute, to stay out of the way of late payments.
 * @returns {Promise<number>}
 */
export async function expireLapsedOrders(pool, limit = 200) {
  const { rows } = await pool.query(
    `SELECT id FROM orders WHERE status IN ('held', 'payment_pending')
       AND hold_expires_at < now() - interval '1 minute' ORDER BY hold_expires_at LIMIT $1`,
    [limit],
  );
  for (const { id } of rows) {
    await withTransaction(pool, async (tx) => {
      const order = await lockOrder(tx, id);
      if (order.live || !['held', 'payment_pending'].includes(order.status)) return; // changed meanwhile
      await transitionOrder(tx, id, order.status, 'expired');
      await freeSeats(tx, [id]);
    });
  }
  return rows.length;
}

// A lapsed hold is shown as expired even before any job records it.
const ORDER_VIEW = `
  SELECT o.id, o.total_paise AS "totalPaise", o.hold_expires_at AS "holdExpiresAt",
    o.closed_reason AS "closedReason", o.created_at AS "createdAt",
    CASE WHEN o.status IN ('held', 'payment_pending') AND o.hold_expires_at <= now()
      THEN 'expired' ELSE o.status END AS status,
    GREATEST(0, ceil(extract(epoch FROM o.hold_expires_at - now())))::int AS "secondsLeft",
    (o.status = 'confirmed'
      AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.order_id = o.id AND t.checked_in_at IS NOT NULL)
      AND e.starts_at - interval '${LIMITS.CANCEL_HOURS_BEFORE} hours' > now()) AS "canCancel",
    json_build_object('id', e.id, 'title', e.title, 'venue', e.venue, 'startsAt', e.starts_at) AS event,
    (SELECT json_agg(json_build_object(
        'id', s.id, 'section', s.section, 'rowLabel', s.row_label,
        'seatNumber', s.seat_number, 'pricePaise', os.price_paise) ORDER BY s.id)
     FROM order_seats os JOIN seats s ON s.id = os.seat_id WHERE os.order_id = o.id) AS seats
  FROM orders o JOIN events e ON e.id = o.event_id`;

export async function listOrders(db, userId) {
  const { rows } = await db.query(`${ORDER_VIEW} WHERE o.user_id = $1 ORDER BY o.created_at DESC, o.id LIMIT 100`, [userId]);
  return rows;
}

export async function getOrder(db, orderId, userId) {
  const { rows } = await db.query(`${ORDER_VIEW} WHERE o.id = $1 AND o.user_id = $2`, [orderId, userId]);
  if (!rows[0]) throw notFound('Order');
  return rows[0];
}

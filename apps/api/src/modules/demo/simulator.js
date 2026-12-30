import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { withTransaction } from '../../db.js';
import { ApiError } from '../../errors.js';
import { holdSeats, rejectTakenSeats, releaseOrder } from '../booking/service.js';
import { createFakeProvider } from '../payments/providers/fake.js';
import { applyPayment, prepareCheckout, saveCheckout, sendRefund, verifyPayment } from '../payments/service.js';

const BUSY = new Set(['55P03', 'BUSY']);
const isBusy = (err) => BUSY.has(err.code) || err.message === 'timeout exceeded when trying to connect';

/**
 * Many buyers rush one small event. They call the same functions as the website's
 * routes, against the real database. Only the network and the bank are pretend.
 *
 * @param {import('pg').Pool} pool a small pool of its own, so real buyers keep theirs
 * @param {{ eventId: string, buyerIds: string[], arrivalMs: number, thinkMs: number, deadlineMs: number,
 *   onProgress: (counters: object) => Promise<void> }} options
 */
export async function simulateRush(pool, { eventId, buyerIds, arrivalMs, thinkMs, deadlineMs, onProgress }) {
  const provider = createFakeProvider('simulated');
  const counters = {
    buyers: buyerIds.length, arrived: 0, attempts: 0, refused: 0, held: 0, confirmed: 0,
    repeatedReports: 0, released: 0, latePayments: 0, leftWithout: 0, busy: 0, errors: 0,
  };
  const deadline = Date.now() + deadlineMs;
  let freeSeats = [];
  let soldOut = false;

  // The live map every buyer looks at. Like a real one, it is slightly out of date.
  async function refresh() {
    const { rows } = await pool.query(
      `SELECT id, state = 'sold' AS sold, state = 'available' OR hold_expires_at <= now() AS free
       FROM seats WHERE event_id = $1 ORDER BY id`,
      [eventId],
    );
    freeSeats = rows.filter((s) => s.free).map((s) => s.id);
    soldOut = rows.every((s) => s.sold);
  }

  async function hold(userId, seatIds) {
    const request = { userId, eventId, seatIds, isDemo: true };
    counters.attempts += 1;
    try {
      await rejectTakenSeats(pool, request);
      const order = await withTransaction(pool, (tx) => holdSeats(tx, request));
      counters.held += 1;
      return order;
    } catch (err) {
      if (err instanceof ApiError) counters.refused += 1;
      else if (isBusy(err)) counters.busy += 1;
      else throw err;
      return null;
    }
  }

  async function pay(userId, orderId) {
    const providerOrderId = await prepareCheckout(pool, provider, orderId, userId);
    return withTransaction(pool, (tx) => saveCheckout(tx, provider, { orderId, userId, providerOrderId }));
  }

  /** Tries again when the database is busy, as real webhooks do. */
  async function report(send) {
    for (;;) {
      try {
        return await send();
      } catch (err) {
        if (!isBusy(err) || Date.now() > deadline) throw err;
        counters.busy += 1;
        await wait(200);
      }
    }
  }

  /** One buyer, from arriving to leaving. */
  async function buyer(userId) {
    await wait(Math.random() * arrivalMs);
    counters.arrived += 1;
    while (Date.now() < deadline && !soldOut) {
      if (freeSeats.length === 0) {
        await wait(200 + Math.random() * 200); // held seats may come back
        continue;
      }
      // Everyone prefers the front, so good seats are fought over.
      const at = Math.floor(Math.random() ** 2 * freeSeats.length);
      const seatIds = freeSeats.slice(at, at + (Math.random() < 0.4 ? 2 : 1));
      // By the time they click, the seat may be gone.
      await wait(Math.random() * 0.4 * thinkMs);
      // Some people click twice.
      const tries = await Promise.all(Array.from({ length: Math.random() < 0.1 ? 2 : 1 }, () => hold(userId, seatIds)));
      const order = tries.find(Boolean);
      if (!order) {
        await wait(50 + Math.random() * 250);
        continue;
      }
      await wait((0.2 + 0.8 * Math.random()) * thinkMs); // typing card details
      const mood = Math.random();
      if (mood < 0.15) {
        await releaseOrder(pool, order.id, userId);
        counters.released += 1;
        return;
      }
      const checkout = await pay(userId, order.id);
      const paid = provider.pay(checkout);
      if (mood < 0.22) {
        // Pays and gives up at the same time. The money must come back.
        await releaseOrder(pool, order.id, userId);
        counters.released += 1;
        counters.latePayments += 1;
      }
      // The browser and the webhook report the same payment together, sometimes twice.
      const payment = await provider.fetchPayment(paid.paymentId);
      const results = await Promise.all([
        report(() => verifyPayment(pool, provider, { orderId: order.id, userId, ...paid })),
        ...Array.from({ length: Math.random() < 0.3 ? 2 : 1 }, () => report(() => applyPayment(pool, provider.name, payment))),
      ]);
      counters.confirmed += results.filter((r) => r === 'confirmed').length;
      counters.repeatedReports += results.filter((r) => r === 'duplicate').length;
      return;
    }
    counters.leftWithout += 1;
  }

  await refresh();
  let running = true;
  const live = (async () => {
    while (running) {
      await wait(400);
      try {
        await refresh();
        await onProgress(counters);
      } catch (err) {
        console.error('Rush simulator could not refresh:', err.message);
      }
    }
  })();
  await Promise.all(
    buyerIds.map((id) => buyer(id).catch((err) => {
      if (isBusy(err)) counters.busy += 1;
      else {
        counters.errors += 1;
        console.error('Simulated buyer failed:', err);
      }
    })),
  );
  running = false;
  await live;

  const { rows } = await pool.query(
    `SELECT r.id FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id
     WHERE o.event_id = $1 AND r.status = 'requested'`,
    [eventId],
  );
  for (const { id } of rows) await sendRefund(pool, provider, id);
  return counters;
}

/**
 * The final check. It trusts nothing the simulator counted, and compares three
 * separate records in the database: seats, sales and money. The one thing it must
 * be told is how many buyers gave up before paying, because only they may be refunded.
 * Any other refund means that someone lost a seat they were holding.
 */
export async function checkNoDoubleSale(db, eventId, latePayments) {
  const { rows } = await db.query(
    `WITH sales AS (
       SELECT os.seat_id, o.status FROM order_seats os JOIN orders o ON o.id = os.order_id
       WHERE o.event_id = $1 AND os.sold_at IS NOT NULL AND os.released_at IS NULL
     ), money AS (
       SELECT p.amount_paise, p.applied AND o.status = 'confirmed' AS kept, r.status = 'processed' AS refunded
       FROM payments p JOIN orders o ON o.id = p.order_id LEFT JOIN refunds r ON r.payment_id = p.id
       WHERE o.event_id = $1
     )
     SELECT
       (SELECT count(*) FROM seats WHERE event_id = $1)::int AS seats,
       (SELECT count(*) FROM seats WHERE event_id = $1 AND state = 'sold')::int AS "seatsSold",
       (SELECT count(*) FROM sales)::int AS sales,
       (SELECT count(*) FROM sales WHERE status <> 'confirmed')::int AS "salesWithoutOrder",
       (SELECT count(*) FROM (SELECT 1 FROM sales GROUP BY seat_id HAVING count(*) > 1) d)::int AS "seatsSoldTwice",
       (SELECT count(*) FROM orders WHERE event_id = $1 AND status = 'confirmed')::int AS "confirmedOrders",
       (SELECT count(*) FROM money WHERE kept)::int AS "paymentsKept",
       (SELECT count(*) FROM money WHERE NOT kept AND refunded)::int AS "paymentsRefunded",
       (SELECT count(*) FROM money WHERE NOT kept AND refunded IS NOT TRUE)::int AS "paymentsLost",
       (SELECT COALESCE(sum(amount_paise), 0) FROM money WHERE kept)::int AS "keptPaise",
       (SELECT COALESCE(sum(total_paise), 0) FROM orders WHERE event_id = $1 AND status = 'confirmed')::int AS "owedPaise"`,
    [eventId],
  );
  const r = rows[0];
  const holdsBroken = r.paymentsRefunded + r.paymentsLost - latePayments;
  const passed = r.seatsSoldTwice === 0 && holdsBroken === 0 && r.salesWithoutOrder === 0 && r.seatsSold === r.sales
    && r.confirmedOrders === r.paymentsKept && r.keptPaise === r.owedPaise && r.paymentsLost === 0;
  return { passed, holdsBroken, ...r };
}

/** The same simulated accounts are used again and again, so runs do not fill the database. */
export async function getSimulatedUsers(db, count) {
  const find = (role, limit) =>
    db.query('SELECT id FROM users WHERE is_simulated AND role = $1 ORDER BY created_at, id LIMIT $2', [role, limit]);
  const create = (role, n) =>
    db.query(
      `INSERT INTO users (email, password_hash, name, role, is_simulated)
       SELECT e, '', 'Simulated', $2, true FROM unnest($1::text[]) e`,
      [Array.from({ length: n }, () => `${randomUUID()}@simulated.invalid`), role],
    );
  for (const [role, wanted] of [['attendee', count], ['organizer', 1]]) {
    const missing = wanted - (await find(role, wanted)).rowCount;
    if (missing > 0) await create(role, missing);
  }
  return {
    buyerIds: (await find('attendee', count)).rows.map((r) => r.id),
    organizerId: (await find('organizer', 1)).rows[0].id,
  };
}

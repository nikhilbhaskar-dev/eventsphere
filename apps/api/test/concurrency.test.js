import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTransaction } from '../src/db.js';
import { confirmOrder, transitionOrder } from '../src/modules/booking/service.js';
import { useApi } from './helpers.js';

// 25 real connections, so requests truly overlap inside Postgres.
const api = useApi({ connections: 25 });

const tally = (results) => results.reduce((t, r) => ({ ...t, [r.status]: (t[r.status] ?? 0) + 1 }), {});
const startPayment = (id) => withTransaction(api.pool, (tx) => transitionOrder(tx, id, 'held', 'payment_pending'));
const confirm = (id) => withTransaction(api.pool, (tx) => confirmOrder(tx, id));
const expireAll = (eventId) => api.pool.query(
  `WITH o AS (UPDATE orders SET hold_expires_at = now() - interval '1 second' WHERE event_id = $1)
   UPDATE seats SET hold_expires_at = now() - interval '1 second' WHERE event_id = $1 AND state = 'held'`,
  [eventId],
);

/** Compares the seats with the orders. Any mismatch is a double booking or a lost seat. */
async function checkBooks(eventId) {
  const { rows } = await api.pool.query(
    `WITH claims AS (
       SELECT os.seat_id, o.id AS order_id, o.status FROM orders o JOIN order_seats os ON os.order_id = o.id
       WHERE o.event_id = $1 AND (
         (os.sold_at IS NOT NULL AND os.released_at IS NULL)
         OR (o.status IN ('held', 'payment_pending') AND o.hold_expires_at > now()))
     )
     SELECT
       (SELECT count(*)::int FROM (SELECT seat_id FROM claims GROUP BY seat_id HAVING count(*) > 1) d) AS "claimedTwice",
       (SELECT count(*)::int FROM claims c JOIN seats s ON s.id = c.seat_id
          WHERE s.order_id IS DISTINCT FROM c.order_id
             OR s.state <> CASE c.status WHEN 'confirmed' THEN 'sold' ELSE 'held' END) AS "seatDisagrees",
       (SELECT count(*)::int FROM seats s WHERE s.event_id = $1
          AND (s.state = 'sold' OR (s.state = 'held' AND s.hold_expires_at > now()))
          AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.seat_id = s.id AND c.order_id = s.order_id)) AS "noOrder"`,
    [eventId],
  );
  expect(rows[0]).toEqual({ claimedTwice: 0, seatDisagrees: 0, noOrder: 0 });
}

// withTransaction logs a warning when it retries a deadlock. The lock order should make that never happen.
let warn;
beforeEach(() => { warn = vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => {
  expect(warn).not.toHaveBeenCalled();
  warn.mockRestore();
});

describe('many buyers at once', () => {
  it('gives one seat to exactly one of 50 buyers', async () => {
    const event = await api.eventOnSale();
    const buyers = await api.buyers(50);
    const results = await Promise.all(buyers.map((b) => b.hold(event.id, [event.seats[0]])));
    expect(tally(results)).toEqual({ 201: 1, 409: 49 });
    await checkBooks(event.id);
  });

  it('never deadlocks on overlapping seats in opposite orders, and never holds part of a request', async () => {
    const event = await api.eventOnSale({ rows: 1, seatsPerRow: 8 });
    const buyers = await api.buyers(40);
    for (let round = 0; round < 5; round += 1) {
      const results = await Promise.all(buyers.map((b, i) => {
        const start = i % 5;
        const wanted = event.seats.slice(start, start + 4);
        return b.hold(event.id, i % 2 ? wanted : wanted.reverse());
      }));
      expect(Object.keys(tally(results)).sort()).toEqual(['201', '409']);
      const { rows } = await api.pool.query(
        `SELECT count(*)::int AS n FROM seats WHERE event_id = $1 AND state = 'held'
         AND hold_expires_at > now() GROUP BY order_id`, [event.id],
      );
      expect(rows.every((r) => r.n === 4)).toBe(true);
      await checkBooks(event.id);
      await expireAll(event.id);
    }
  });

  it('sells out exactly: 100 buyers, 30 seats', async () => {
    const event = await api.eventOnSale({ rows: 3, seatsPerRow: 10 });
    const buyers = await api.buyers(100);
    // Each buyer keeps trying seats from a random starting point until one works or none are left.
    const won = await Promise.all(buyers.map(async (b) => {
      const offset = Math.floor(Math.random() * 30);
      for (let i = 0; i < 30; i += 1) {
        const res = await b.hold(event.id, [event.seats[(offset + i) % 30]]);
        if (res.status === 201) return res.body.order.id;
        expect(res.status).toBe(409);
      }
      return null;
    }));
    const orders = won.filter(Boolean);
    expect(orders).toHaveLength(30);
    await Promise.all(orders.map(async (id) => { await startPayment(id); await confirm(id); }));
    const { rows } = await api.pool.query(
      `SELECT count(*)::int AS sales, count(DISTINCT os.seat_id)::int AS seats
       FROM order_seats os JOIN orders o ON o.id = os.order_id
       WHERE o.event_id = $1 AND os.sold_at IS NOT NULL`, [event.id],
    );
    expect(rows[0]).toEqual({ sales: 30, seats: 30 });
    await checkBooks(event.id);
  });
});

describe('one buyer sending many requests at once', () => {
  it('cannot beat the seat limit', async () => {
    const event = await api.eventOnSale({ maxSeatsPerUser: 3 });
    const [buyer] = await api.buyers(1);
    const results = await Promise.all(event.seats.map((seat) => buyer.hold(event.id, [seat])));
    expect(tally(results)).toEqual({ 201: 3, 409: 17 });
    await checkBooks(event.id);
  });

  it('gets one order from 20 copies of the same request', async () => {
    const event = await api.eventOnSale();
    const [buyer] = await api.buyers(1);
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => buyer.hold(event.id, event.seats.slice(0, 2), key)),
    );
    expect(tally(results)).toEqual({ 201: 20 });
    expect(new Set(results.map((r) => r.body.order.id)).size).toBe(1);
    expect((await buyer.get('/orders')).body.orders).toHaveLength(1);
  });
});

describe('races around expiry, payment and cancellation', () => {
  it('gives an expired seat to exactly one new buyer', async () => {
    const event = await api.eventOnSale();
    const [first, ...others] = await api.buyers(31);
    await first.hold(event.id, [event.seats[0]]);
    await expireAll(event.id);
    const results = await Promise.all(others.map((b) => b.hold(event.id, [event.seats[0]])));
    expect(tally(results)).toEqual({ 201: 1, 409: 29 });
    await checkBooks(event.id);
  });

  it('lets a late payment or a new hold win, never both', async () => {
    const [payer, rival] = await api.buyers(2);
    const event = await api.eventOnSale({ rows: 4, seatsPerRow: 5, maxSeatsPerUser: 20 });
    const orders = [];
    for (const seat of event.seats) orders.push({ seat, id: (await payer.hold(event.id, [seat])).body.order.id });
    await Promise.all(orders.map((o) => startPayment(o.id)));
    await expireAll(event.id);

    const outcomes = await Promise.all(orders.map(async (o) => {
      const [sale, hold] = await Promise.all([confirm(o.id), rival.hold(event.id, [o.seat])]);
      return [sale.confirmed, hold.status];
    }));
    for (const [confirmed, status] of outcomes) expect(status).toBe(confirmed ? 409 : 201);
    await checkBooks(event.id);
  });

  it('confirms once when the same payment is reported 10 times at once', async () => {
    const event = await api.eventOnSale();
    const [buyer] = await api.buyers(1);
    const { id } = (await buyer.hold(event.id, event.seats.slice(0, 3))).body.order;
    await startPayment(id);
    const results = await Promise.all(Array.from({ length: 10 }, () => confirm(id)));
    expect(results.filter((r) => r.confirmed)).toHaveLength(1);
    await checkBooks(event.id);
  });

  it('either confirms or releases, never both', async () => {
    const event = await api.eventOnSale({ maxSeatsPerUser: 20 });
    const [buyer] = await api.buyers(1);
    await Promise.all(event.seats.map(async (seat) => {
      const { id } = (await buyer.hold(event.id, [seat])).body.order;
      await startPayment(id);
      const [sale, release] = await Promise.all([confirm(id), buyer.post(`/orders/${id}/release`)]);
      expect(release.status).toBe(sale.confirmed ? 409 : 200);
    }));
    await checkBooks(event.id);
  });

  it('sees a release that was still in progress when the payment arrived', async () => {
    const event = await api.eventOnSale();
    const [buyer] = await api.buyers(1);
    const { id } = (await buyer.hold(event.id, [event.seats[0]])).body.order;
    await startPayment(id);

    const release = await api.pool.connect();
    try {
      await release.query('BEGIN');
      await transitionOrder(release, id, 'payment_pending', 'released');
      const { pid } = (await release.query('SELECT pg_backend_pid() AS pid')).rows[0];
      const sale = confirm(id);
      // Commit the release only once Postgres says the sale is waiting for it.
      await vi.waitFor(async () => {
        const { rows } = await api.pool.query(
          'SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid],
        );
        expect(rows).toHaveLength(1);
      }, { timeout: 2000, interval: 20 });
      await release.query('COMMIT');
      expect(await sale).toEqual({ confirmed: false, reason: 'released' });
    } finally {
      release.release();
    }
  });

  it('leaves no live hold when an event is cancelled in the middle of a rush', async () => {
    const event = await api.eventOnSale({ rows: 4, seatsPerRow: 10 });
    const buyers = await api.buyers(40);
    const holds = buyers.map((b, i) => b.hold(event.id, [event.seats[i]]));
    const cancel = api.organizer.post(`/events/${event.id}/cancel`);
    expect(Object.keys(tally(await Promise.all(holds))).every((s) => ['201', '409'].includes(s))).toBe(true);
    expect((await cancel).status).toBe(200);
    const { rows } = await api.pool.query(
      "SELECT count(*)::int AS n FROM seats WHERE event_id = $1 AND state <> 'available'", [event.id],
    );
    expect(rows[0].n).toBe(0);
    await checkBooks(event.id);
  });
});

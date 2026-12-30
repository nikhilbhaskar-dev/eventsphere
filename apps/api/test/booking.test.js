import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTransaction } from '../src/db.js';
import { confirmOrder, transitionOrder } from '../src/modules/booking/service.js';
import { eventInput, inDays, seatMapInput, useApi } from './helpers.js';

const api = useApi();
let asha;
let ravi;
beforeAll(async () => { [asha, ravi] = await api.buyers(2); });

const code = (res) => res.body.error?.code;
const expire = (orderId) => api.pool.query(
  `WITH o AS (UPDATE orders SET hold_expires_at = now() - interval '1 second' WHERE id = $1)
   UPDATE seats SET hold_expires_at = now() - interval '1 second' WHERE order_id = $1 AND state = 'held'`,
  [orderId],
);
const startPayment = (id) => withTransaction(api.pool, (tx) => transitionOrder(tx, id, 'held', 'payment_pending'));
const confirm = (id) => withTransaction(api.pool, (tx) => confirmOrder(tx, id));
const stateOf = async (event) => (await asha.get(`/events/${event.id}/seats`)).body.seats.map((s) => s.state);

describe('holding seats', () => {
  it('holds for 8 minutes at the database price', async () => {
    const event = await api.eventOnSale({ pricePaise: 12345 });
    const res = await asha.hold(event.id, event.seats.slice(0, 2));
    expect(res.status).toBe(201);
    expect(res.body.order).toMatchObject({ status: 'held', totalPaise: 24690 });

    const { order } = (await asha.get(`/orders/${res.body.order.id}`)).body;
    expect(order.secondsLeft).toBeGreaterThan(470);
    expect(order.secondsLeft).toBeLessThanOrEqual(480);
    expect(order.seats.map((s) => s.id)).toEqual(event.seats.slice(0, 2));
    expect((await stateOf(event)).slice(0, 3)).toEqual(['held', 'held', 'available']);
  });

  it('holds nothing if one seat is taken, and names that seat', async () => {
    const event = await api.eventOnSale();
    const [a, b, c] = event.seats;
    await ravi.hold(event.id, [b]);
    const res = await asha.hold(event.id, [a, b, c]);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'SEATS_UNAVAILABLE', details: { seatIds: [b] } });
    expect((await stateOf(event)).slice(0, 3)).toEqual(['available', 'held', 'available']);
  });

  it('counts the seat limit across orders, and frees it on release', async () => {
    const event = await api.eventOnSale({ maxSeatsPerUser: 3 });
    const first = await asha.hold(event.id, event.seats.slice(0, 2));
    expect(code(await asha.hold(event.id, event.seats.slice(2, 4)))).toBe('SEAT_LIMIT');
    await asha.post(`/orders/${first.body.order.id}/release`);
    expect((await asha.hold(event.id, event.seats.slice(2, 5))).status).toBe(201);
  });

  it('refuses events that are not on sale', async () => {
    const event = await api.eventOnSale();
    const set = (sql) => api.pool.query(`UPDATE events SET ${sql} WHERE id = $1`, [event.id]);
    const seat = [event.seats[0]];
    await set("sale_starts_at = now() + interval '1 hour'");
    expect(code(await asha.hold(event.id, seat))).toBe('SALE_NOT_OPEN');
    await set("sale_starts_at = now() - interval '2 hours', starts_at = now() - interval '1 hour'");
    expect(code(await asha.hold(event.id, seat))).toBe('SALE_ENDED');
    await set("starts_at = now() + interval '1 day', status = 'cancelled'");
    expect(code(await asha.hold(event.id, seat))).toBe('EVENT_CANCELLED');
    await set("status = 'draft'");
    expect((await asha.hold(event.id, seat)).status).toBe(404);
  });

  it('refuses bad input, unknown seats, other events\' seats and visitors', async () => {
    const [event, other] = [await api.eventOnSale(), await api.eventOnSale()];
    const [a] = event.seats;
    for (const bad of [[], [a, a], ['1'], [1.5], [-1], event.seats.concat(event.seats)]) {
      expect((await asha.hold(event.id, bad)).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await asha.hold(event.id, [a, other.seats[0]])).status).toBe(404);
    expect((await asha.hold(event.id, [2_000_000_000])).status).toBe(404);
    expect((await asha.hold(randomUUID(), [a])).status).toBe(404);
    expect((await api.browser().hold(event.id, [a])).status).toBe(401);
    expect(await stateOf(event)).not.toContain('held');
  });
});

describe('expiry with no cleanup job', () => {
  it('lets someone else take an expired seat, and shows the old order as expired', async () => {
    const event = await api.eventOnSale();
    const seat = [event.seats[0]];
    const old = (await asha.hold(event.id, seat)).body.order;
    await expire(old.id);
    expect((await stateOf(event))[0]).toBe('available');
    expect((await ravi.hold(event.id, seat)).status).toBe(201);

    expect((await asha.get(`/orders/${old.id}`)).body.order).toMatchObject({ status: 'expired', secondsLeft: 0 });
    // Releasing the old order must not free the seat Ravi now holds.
    expect(code(await asha.post(`/orders/${old.id}/release`))).toBe('HOLD_EXPIRED');
    expect((await stateOf(event))[0]).toBe('held');
  });
});

describe('orders', () => {
  it('belong to one person', async () => {
    const event = await api.eventOnSale();
    const { id } = (await asha.hold(event.id, [event.seats[0]])).body.order;
    expect((await ravi.get(`/orders/${id}`)).status).toBe(404);
    expect((await ravi.post(`/orders/${id}/release`)).status).toBe(404);
    expect((await ravi.get('/orders')).body.orders.some((o) => o.id === id)).toBe(false);
    expect((await asha.get('/orders')).body.orders.some((o) => o.id === id)).toBe(true);
    expect((await stateOf(event))[0]).toBe('held');
  });

  it('can be released twice without harm', async () => {
    const event = await api.eventOnSale();
    const { id } = (await asha.hold(event.id, [event.seats[0]])).body.order;
    for (let i = 0; i < 2; i += 1) {
      const res = await asha.post(`/orders/${id}/release`);
      expect(res).toMatchObject({ status: 200, body: { order: { status: 'released' } } });
    }
    expect((await stateOf(event))[0]).toBe('available');
  });

  it('are ended when the organizer cancels the event', async () => {
    const event = await api.eventOnSale();
    const { id } = (await asha.hold(event.id, event.seats.slice(0, 2))).body.order;
    await api.organizer.post(`/events/${event.id}/cancel`);
    expect((await asha.get(`/orders/${id}`)).body.order).toMatchObject({
      status: 'released', closedReason: 'event_cancelled',
    });
    expect(await stateOf(event)).not.toContain('held');
  });
});

describe('idempotency keys', () => {
  it('returns the first answer to a retry', async () => {
    const event = await api.eventOnSale();
    const key = randomUUID();
    const first = await asha.hold(event.id, [event.seats[0]], key);
    const retry = await asha.hold(event.id, [event.seats[0]], key);
    expect(retry).toMatchObject({ status: 201, body: first.body });
  });

  it('rejects a missing key, and a key reused for other seats or another event', async () => {
    const [event, other] = [await api.eventOnSale(), await api.eventOnSale()];
    const key = randomUUID();
    await asha.hold(event.id, [event.seats[0]], key);
    expect(code(await asha.hold(event.id, [event.seats[1]], key))).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(code(await asha.hold(other.id, [event.seats[0]], key))).toBe('IDEMPOTENCY_KEY_REUSED');
    const none = await asha.post(`/events/${event.id}/holds`, { seatIds: [event.seats[1]] });
    expect(code(none)).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('keeps one person\'s keys apart from another\'s, and allows a retry after failure', async () => {
    const event = await api.eventOnSale();
    const key = randomUUID();
    const seat = [event.seats[0]];
    const { id } = (await asha.hold(event.id, seat, key)).body.order;
    expect(code(await ravi.hold(event.id, seat, key))).toBe('SEATS_UNAVAILABLE');
    await asha.post(`/orders/${id}/release`);
    expect((await ravi.hold(event.id, seat, key)).status).toBe(201);
  });
});

describe('confirming (called after payment, from milestone 4)', () => {
  const holdAndPay = async (buyer, event, seats) => {
    const { id } = (await buyer.hold(event.id, seats)).body.order;
    await startPayment(id);
    return id;
  };

  it('sells the seats once, however often it is called', async () => {
    const event = await api.eventOnSale();
    const id = await holdAndPay(asha, event, event.seats.slice(0, 2));
    expect(await confirm(id)).toEqual({ confirmed: true });
    expect(await confirm(id)).toEqual({ confirmed: false, reason: 'already_confirmed' });
    expect((await stateOf(event)).slice(0, 3)).toEqual(['sold', 'sold', 'available']);
    expect(code(await asha.post(`/orders/${id}/release`))).toBe('INVALID_TRANSITION');
  });

  it('accepts a late payment if the seats are still free', async () => {
    const event = await api.eventOnSale();
    const id = await holdAndPay(asha, event, [event.seats[0]]);
    await expire(id);
    expect(await confirm(id)).toEqual({ confirmed: true });
  });

  it('refuses a late payment if any seat is gone, and sells none of them', async () => {
    const event = await api.eventOnSale();
    const id = await holdAndPay(asha, event, event.seats.slice(0, 2));
    await expire(id);
    await ravi.hold(event.id, [event.seats[1]]);
    expect(await confirm(id)).toEqual({ confirmed: false, reason: 'seats_taken' });
    expect(await stateOf(event)).not.toContain('sold');
  });

  it('refuses a late payment that would break the seat limit', async () => {
    const event = await api.eventOnSale({ maxSeatsPerUser: 2 });
    const id = await holdAndPay(asha, event, event.seats.slice(0, 2));
    await expire(id);
    await asha.hold(event.id, event.seats.slice(2, 4));
    expect(await confirm(id)).toEqual({ confirmed: false, reason: 'seat_limit' });
  });

  it('refuses released orders and cancelled events', async () => {
    const event = await api.eventOnSale();
    const id = await holdAndPay(asha, event, [event.seats[0]]);
    await asha.post(`/orders/${id}/release`);
    expect(await confirm(id)).toEqual({ confirmed: false, reason: 'released' });

    const late = await holdAndPay(asha, event, [event.seats[0]]);
    await expire(late);
    await api.pool.query("UPDATE events SET status = 'cancelled' WHERE id = $1", [event.id]);
    expect(await confirm(late)).toEqual({ confirmed: false, reason: 'event_closed' });
  });

  it('cannot skip payment', async () => {
    const event = await api.eventOnSale();
    const { id } = (await asha.hold(event.id, [event.seats[0]])).body.order;
    await expect(confirm(id)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    expect((await stateOf(event))[0]).toBe('held');
  });
});

describe('the database as the last line of defence', () => {
  it('rejects a second sale even when buggy code overwrites the seat', async () => {
    const event = await api.eventOnSale();
    const seat = event.seats[0];
    const first = (await asha.hold(event.id, [seat])).body.order.id;
    await startPayment(first);
    await confirm(first);

    // Simulate the bug: the sold seat is wrongly put back on sale and sold again.
    await api.pool.query("UPDATE seats SET state = 'available', order_id = NULL WHERE id = $1", [seat]);
    const second = (await ravi.hold(event.id, [seat])).body.order.id;
    await startPayment(second);
    await expect(confirm(second)).rejects.toMatchObject({ constraint: 'order_seats_one_active_sale' });
  });

  it('allows a new sale after the first one is cancelled', async () => {
    const event = await api.eventOnSale();
    const seat = event.seats[0];
    const first = (await asha.hold(event.id, [seat])).body.order.id;
    await startPayment(first);
    await confirm(first);
    await api.pool.query("UPDATE seats SET state = 'available', order_id = NULL WHERE id = $1", [seat]);
    await api.pool.query('UPDATE order_seats SET released_at = now() WHERE order_id = $1', [first]);
    const second = (await ravi.hold(event.id, [seat])).body.order.id;
    await startPayment(second);
    expect(await confirm(second)).toEqual({ confirmed: true });
  });

  it('rejects a seat pointing at another event\'s order', async () => {
    const [event, other] = [await api.eventOnSale(), await api.eventOnSale()];
    const { id } = (await asha.hold(event.id, [event.seats[0]])).body.order;
    await expect(api.pool.query(
      "UPDATE seats SET state = 'held', order_id = $2, hold_expires_at = now() WHERE id = $1", [other.seats[0], id],
    )).rejects.toMatchObject({ constraint: 'seats_order_fkey' });
  });
});

it('hides seats of draft events from holds by their organizer too', async () => {
  const organizer = await api.signUp('organizer');
  const { event } = (await organizer.post('/events', eventInput({ saleStartsAt: inDays(-1) }))).body;
  await organizer.put(`/events/${event.id}/seat-map`, seatMapInput());
  const seat = (await organizer.get(`/events/${event.id}/seats`)).body.seats[0].id;
  expect((await organizer.hold(event.id, [seat])).status).toBe(404);
});

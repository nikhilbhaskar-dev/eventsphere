import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startRun } from '../src/modules/demo/service.js';
import { checkNoDoubleSale } from '../src/modules/demo/simulator.js';
import { createFakeProvider } from '../src/modules/payments/providers/fake.js';
import { prepareCheckout, sendRefund } from '../src/modules/payments/service.js';
import { useApi } from './helpers.js';

const api = useApi({
  rateLimits: { demoPerIp: { limit: 4, windowSeconds: 60 } },
  settings: { demo: { buyers: 1000, arrivalMs: 800, thinkMs: 800, deadlineMs: 12_000 } },
});
const sql = async (text, values) => (await api.pool.query(text, values)).rows;
const start = () => api.browser().post('/demo/runs');
const read = async (id) => (await api.browser().get(`/demo/runs/${id}`)).body;
let errors;
beforeEach(() => { errors = vi.spyOn(console, 'error'); });

async function finished(id) {
  await vi.waitFor(async () => expect((await read(id)).run.status).not.toBe('running'), { timeout: 14_000, interval: 150 });
  return read(id);
}

describe('rush simulator', () => {
  let eventId;
  let late;

  it('1,000 buyers, 100 seats: every seat is sold once and all other money goes back', async () => {
    const replies = await Promise.all([start(), start()]);
    const id = replies[0].body.id ?? replies[1].body.id;
    // The second visitor either joins the same run, or is told it is busy.
    expect(replies.map((r) => r.status).sort()[1]).not.toBe(replies.map((r) => r.status).sort()[0]);
    await vi.waitFor(async () => expect((await read(id)).run.counters.arrived).toBeGreaterThan(0), 5000);
    expect((await start()).body).toEqual({ id, joined: true });

    const { run, map } = await finished(id);
    expect(run.status).toBe('finished');
    expect(run.result).toMatchObject({
      passed: true, seats: 100, seatsSold: 100, sales: 100, seatsSoldTwice: 0, paymentsLost: 0, salesWithoutOrder: 0,
    });
    expect(run.counters).toMatchObject({ buyers: 1000, arrived: 1000, errors: 0 });
    expect(run.counters.refused).toBeGreaterThan(0); // there really was a fight for seats
    expect(run.result.paymentsRefunded).toBe(run.counters.latePayments);
    expect(map.seats).toHaveLength(100);
    expect(errors).not.toHaveBeenCalled();
    eventId = run.eventId;
    late = run.counters.latePayments;
  }, 25_000);

  it('stays invisible: no emails, no messages, no way in for real people', async () => {
    expect(await sql('SELECT 1 FROM outbox')).toEqual([]);
    const [buyer] = await api.buyers(1);
    expect((await buyer.get(`/events/${eventId}`)).status).toBe(404);
    expect((await buyer.get('/events')).body.events).toEqual([]);
    const unsold = await api.eventOnSale();
    await sql('UPDATE events SET is_demo = true WHERE id = $1', [unsold.id]);
    expect((await buyer.hold(unsold.id, [unsold.seats[0]])).status).toBe(404);
    expect((await buyer.post(`/events/${eventId}/queue`)).status).toBe(404);
    const [{ email }] = await sql('SELECT email FROM users WHERE is_simulated LIMIT 1');
    expect((await buyer.post('/auth/login', { email, password: 'anything' })).status).toBe(401);
  });

  it('never lets pretend money pay for a real order, or a real provider see a pretend refund', async () => {
    const event = await api.eventOnSale();
    const [buyer] = await api.buyers(1);
    const { order } = (await buyer.hold(event.id, [event.seats[0]])).body;
    await expect(prepareCheckout(api.pool, createFakeProvider('simulated'), order.id, buyer.user.id)).rejects.toMatchObject({ status: 404 });

    const [payment] = await sql(
      `SELECT p.id FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.event_id = $1 AND p.applied LIMIT 1`, [eventId]);
    const [refund] = await sql("INSERT INTO refunds (payment_id, amount_paise, reason) VALUES ($1, 1, 'test') RETURNING id", [payment.id]);
    await sendRefund(api.pool, api.provider, refund.id);
    expect(api.provider.refundCalls).toBe(0);
    await sql('DELETE FROM refunds WHERE id = $1', [refund.id]);
  });

  it('has a final check that notices every kind of mistake', async () => {
    expect((await checkNoDoubleSale(api.pool, eventId, late)).passed).toBe(true);
    // One more refund than buyers who gave up: somebody lost a seat they held.
    expect(await checkNoDoubleSale(api.pool, eventId, late - 1)).toMatchObject({ passed: false, holdsBroken: 1 });
    const anOrder = '(SELECT id FROM orders WHERE event_id = $1 AND status = \'confirmed\' LIMIT 1)';
    const mistakes = {
      'one seat sold twice': `WITH s AS (SELECT seat_id, order_id FROM order_seats WHERE order_id = ${anOrder} LIMIT 1),
         o AS (SELECT id FROM orders WHERE event_id = $1 AND status = 'confirmed' AND id <> (SELECT order_id FROM s) LIMIT 1)
         INSERT INTO order_seats (order_id, seat_id, price_paise, sold_at) SELECT o.id, s.seat_id, 100, now() FROM s, o`,
      'sold seat back on sale': `UPDATE seats SET state = 'available', order_id = NULL WHERE id = (SELECT min(id) FROM seats WHERE event_id = $1)`,
      'wrong amount kept': `UPDATE payments SET amount_paise = amount_paise + 1 WHERE applied AND order_id = ${anOrder}`,
      'money kept without seats': `UPDATE payments SET applied = false WHERE order_id = ${anOrder}`,
      'order without payment': `DELETE FROM payments WHERE order_id = ${anOrder}`,
    };
    for (const [name, change] of Object.entries(mistakes)) {
      const tx = await api.pool.connect();
      await tx.query('BEGIN; DROP INDEX order_seats_one_active_sale');
      try {
        expect((await tx.query(change, [eventId])).rowCount, name).toBeGreaterThan(0);
        expect((await checkNoDoubleSale(tx, eventId, late)).passed, name).toBe(false);
      } finally {
        await tx.query('ROLLBACK');
        tx.release();
      }
    }
  });

  it('recovers when a server stops in the middle of a run', async () => {
    const [dead] = await sql("INSERT INTO demo_runs (updated_at) VALUES (now() - interval '1 minute') RETURNING id");
    expect((await read(dead.id)).run.status).toBe('failed');
    api.config.demo = { buyers: 20, arrivalMs: 50, thinkMs: 50, deadlineMs: 300 };
    const run = await startRun(api);
    await expect(startRun(api)).rejects.toMatchObject({ code: 'DEMO_BUSY' });
    await run.done;
    expect((await read(run.id)).run.status).toBe('finished');
  });

  it('keeps the newest runs, and never deletes a real event', async () => {
    const event = await api.eventOnSale();
    // Points at a real event, as only a bug could.
    await sql("INSERT INTO demo_runs (status, event_id, created_at) VALUES ('finished', $1, now() - interval '2 days')", [event.id]);
    await sql("INSERT INTO demo_runs (status, created_at) SELECT 'finished', now() + interval '1 minute' FROM generate_series(1, 10)");
    const run = await startRun(api);
    await run.done;
    expect(await sql('SELECT 1 FROM events WHERE id = $1', [eventId])).toEqual([]); // the first run is gone
    expect((await api.organizer.get(`/events/${event.id}/seats`)).body.seats).toHaveLength(20);
    expect((await sql("SELECT count(*)::int AS n FROM demo_runs WHERE status <> 'running'"))[0].n).toBe(11);
    expect((await sql('SELECT count(*)::int AS n FROM users WHERE is_simulated'))[0].n).toBe(1001); // reused
  });

  it('limits how many runs one visitor can start', async () => {
    const statuses = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await start();
      statuses.push(res.status);
      if (res.status === 202) await finished(res.body.id);
    }
    expect(statuses.at(-1)).toBe(429);
  });
});

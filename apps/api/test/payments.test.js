import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPayment, retryRefund, sendRefund } from '../src/modules/payments/service.js';
import { useApi } from './helpers.js';

const api = useApi({ connections: 25 });
const { provider } = api;
let buyer;
let rival;
let event;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // failures below are expected and logged
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  provider.failNext = [];
  provider.refundStatus = 'processed';
  [buyer, rival] = await api.buyers(2);
  event = await api.eventOnSale();
});

const code = (res) => res.body.error?.code;
const orderOf = async (id, who = buyer) => (await who.get(`/orders/${id}`)).body.order;
const seatStates = async () => (await buyer.get(`/events/${event.id}/seats`)).body.seats.map((s) => s.state);
/** What the worker does: its messages, then its safety net, then anything that added. */
const jobs = async () => {
  await api.work();
  await api.maintain();
  await api.work();
};
const sql = async (text, values) => (await api.pool.query(text, values)).rows;

/** Holds seats and opens the payment window. */
async function startOrder(seats = [event.seats[0]], who = buyer) {
  const { id } = (await who.hold(event.id, seats)).body.order;
  const { checkout } = (await who.checkout(id)).body;
  return { id, ...checkout };
}
const paidEvent = (order, paymentId, over = {}) => ({
  eventId: randomUUID(),
  type: 'payment.captured',
  payload: {
    payment: {
      paymentId, providerOrderId: order.providerOrderId, amountPaise: order.amountPaise,
      currency: 'INR', captured: true, ...over,
    },
  },
});
async function buy(seats) {
  const order = await startOrder(seats);
  const paid = provider.pay(order);
  expect((await buyer.post(`/orders/${order.id}/verify-payment`, paid)).status).toBe(200);
  return { ...order, ...paid };
}
const expire = (id) => api.pool.query(
  `WITH o AS (UPDATE orders SET hold_expires_at = now() - interval '1 second' WHERE id = $1)
   UPDATE seats SET hold_expires_at = now() - interval '1 second' WHERE order_id = $1 AND state = 'held'`, [id],
);
const refundsOf = (orderId) => sql(
  `SELECT r.* FROM refunds r JOIN payments p ON p.id = r.payment_id WHERE p.order_id = $1`, [orderId],
);
const skipRefundWait = (orderId) => api.pool.query(
  `UPDATE refunds SET last_attempt_at = now() - interval '1 hour'
   WHERE payment_id IN (SELECT id FROM payments WHERE order_id = $1)`, [orderId],
);
const refundsMadeFor = async (orderId) => {
  const ids = (await refundsOf(orderId)).map((r) => r.id);
  return provider.madeRefunds().filter((r) => ids.some((id) => r.refundKey.startsWith(id)));
};

describe('paying', () => {
  it('confirms after the server has checked with the provider', async () => {
    const order = await buy(event.seats.slice(0, 2));
    expect(await orderOf(order.id)).toMatchObject({ status: 'confirmed', canCancel: true });
    expect((await seatStates()).slice(0, 3)).toEqual(['sold', 'sold', 'available']);
  });

  it('charges the price from the database', async () => {
    expect(await startOrder(event.seats.slice(0, 3))).toMatchObject({ amountPaise: 150000, currency: 'INR' });
  });

  it('rejects a forged signature, and a real payment for another order', async () => {
    const order = await startOrder();
    const other = await startOrder([event.seats[1]]);
    const real = provider.pay(other);
    for (const claim of [
      { paymentId: 'pay_made_up', signature: 'f'.repeat(64) },
      { paymentId: real.paymentId, signature: real.signature },
      { paymentId: real.paymentId, signature: 'é' },
    ]) {
      expect(code(await buyer.post(`/orders/${order.id}/verify-payment`, claim))).toBe('PAYMENT_NOT_VERIFIED');
    }
    expect((await orderOf(order.id)).status).toBe('payment_pending');
  });

  it('does not confirm a payment that is not captured yet, but does once it is', async () => {
    const order = await startOrder();
    const paid = provider.pay({ ...order, captured: false });
    const verify = () => buyer.post(`/orders/${order.id}/verify-payment`, paid);
    expect(await verify()).toMatchObject({ status: 202, body: { order: { status: 'payment_pending' } } });
    provider.capture(paid.paymentId);
    expect(await verify()).toMatchObject({ status: 200, body: { order: { status: 'confirmed' } } });
  });

  it('keeps the order open when the provider is down, and finishes later', async () => {
    const order = await startOrder();
    const paid = provider.pay(order);
    provider.failNext = [{ call: 'fetchPayment' }];
    expect((await buyer.post(`/orders/${order.id}/verify-payment`, paid)).status).toBe(202);
    await api.webhook(paidEvent(order, paid.paymentId));
    expect((await orderOf(order.id)).status).toBe('confirmed');
  });

  it('keeps the seats held when checkout cannot start', async () => {
    const { id } = (await buyer.hold(event.id, [event.seats[0]])).body.order;
    provider.failNext = [{ call: 'createOrder' }];
    expect(await buyer.checkout(id)).toMatchObject({ status: 502 });
    expect((await orderOf(id)).status).toBe('held');
    expect((await buyer.checkout(id)).status).toBe(200);
  });

  it('opens one provider order, even from 10 checkouts at once', async () => {
    const { id } = (await buyer.hold(event.id, [event.seats[0]])).body.order;
    const results = await Promise.all(Array.from({ length: 10 }, () => buyer.checkout(id)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(new Set(results.map((r) => r.body.checkout.providerOrderId)).size).toBe(1);
  });

  it('will not start paying for an expired, ending, released or someone else\'s order', async () => {
    const { id } = (await buyer.hold(event.id, [event.seats[0]])).body.order;
    expect((await rival.checkout(id)).status).toBe(404);
    await sql("UPDATE orders SET hold_expires_at = now() + interval '30 seconds' WHERE id = $1", [id]);
    expect(code(await buyer.checkout(id))).toBe('HOLD_ENDING');
    await expire(id);
    expect(code(await buyer.checkout(id))).toBe('HOLD_EXPIRED');
    const second = (await buyer.hold(event.id, [event.seats[1]])).body.order.id;
    await buyer.post(`/orders/${second}/release`);
    expect(code(await buyer.checkout(second))).toBe('INVALID_TRANSITION');
  });
});

describe('webhooks', () => {
  it('confirms an order when the browser never came back', async () => {
    const order = await startOrder();
    const { paymentId } = provider.pay(order);
    expect((await api.webhook(paidEvent(order, paymentId))).status).toBe(200);
    expect((await orderOf(order.id)).status).toBe('confirmed');
  });

  it('rejects a changed body, a missing signature and an empty body, and saves nothing', async () => {
    const order = await startOrder();
    const event_ = paidEvent(order, 'pay_forged');
    const { body, headers } = provider.signWebhook(event_);
    const post = (b, h) => fetch(`${api.url}/webhooks/fake`, { method: 'POST', body: b, headers: h });
    expect((await post(body.replace('pay_forged', 'pay_other'), headers)).status).toBe(400);
    expect((await post(body, {})).status).toBe(400);
    expect((await post(undefined, headers)).status).toBe(400);
    expect(await sql('SELECT 1 FROM webhook_events WHERE provider_event_id = $1', [event_.eventId])).toEqual([]);
    expect((await orderOf(order.id)).status).toBe('payment_pending');
  });

  it('handles the same event delivered 10 times at once, together with the browser', async () => {
    const order = await startOrder();
    const paid = provider.pay(order);
    const event_ = paidEvent(order, paid.paymentId);
    const results = await Promise.all([
      buyer.post(`/orders/${order.id}/verify-payment`, paid),
      ...Array.from({ length: 10 }, () => api.webhook(event_)),
    ]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await orderOf(order.id)).status).toBe('confirmed');
    expect(await sql('SELECT applied FROM payments WHERE order_id = $1', [order.id])).toEqual([{ applied: true }]);
    expect(await refundsOf(order.id)).toEqual([]);
    expect(await sql('SELECT 1 FROM webhook_events WHERE provider_event_id = $1', [event_.eventId])).toHaveLength(1);
  });

  it('treats later reports of the same payment as done, not as errors', async () => {
    const order = await buy();
    const again = await buyer.post(`/orders/${order.id}/verify-payment`, {
      paymentId: order.paymentId, signature: order.signature,
    });
    expect(again).toMatchObject({ status: 200, body: { order: { status: 'confirmed' } } });
    const repeat = paidEvent(order, order.paymentId); // same payment, new event ID
    await api.webhook(repeat);
    const [saved] = await sql('SELECT processed_at, last_error FROM webhook_events WHERE provider_event_id = $1', [repeat.eventId]);
    expect(saved).toEqual({ processed_at: expect.any(Date), last_error: null });
  });

  it('ignores an old "paid" event that arrives after the refund', async () => {
    const order = await buy();
    await buyer.cancel(order.id);
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refunded');
    await api.webhook(paidEvent(order, order.paymentId));
    expect((await orderOf(order.id)).status).toBe('refunded');
    expect((await seatStates())[0]).toBe('available');
  });

  it('answers 200 to events it does not use, and to payments it does not know', async () => {
    expect((await api.webhook({ eventId: randomUUID(), type: 'invoice.paid', payload: {} })).status).toBe(200);
    const stranger = paidEvent({ providerOrderId: 'order_other_app', amountPaise: 100 }, 'pay_x');
    expect((await api.webhook(stranger)).status).toBe(200);
  });

  it('saves an event it could not act on, and the job finishes it', async () => {
    const order = await startOrder();
    const { paymentId } = provider.pay(order);
    const parse = vi.spyOn(provider, 'parseEvent').mockImplementationOnce(() => { throw new Error('bug'); });
    expect((await api.webhook(paidEvent(order, paymentId))).status).toBe(200);
    expect((await orderOf(order.id)).status).toBe('payment_pending');
    parse.mockRestore();
    await jobs();
    expect((await orderOf(order.id)).status).toBe('confirmed');
  });
});

describe('late and unexpected payments', () => {
  it('confirms a late payment if the seats are still free', async () => {
    const order = await startOrder();
    await expire(order.id);
    await api.webhook(paidEvent(order, provider.pay(order).paymentId));
    expect((await orderOf(order.id)).status).toBe('confirmed');
  });

  it('refunds a late payment if any seat is gone, and frees the rest', async () => {
    const order = await startOrder(event.seats.slice(0, 2));
    await expire(order.id);
    const theirs = await startOrder([event.seats[1]], rival);
    await api.webhook(paidEvent(order, provider.pay(order).paymentId));
    expect(await orderOf(order.id)).toMatchObject({ status: 'refund_pending', closedReason: 'seats_taken' });
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refunded');
    expect(await refundsMadeFor(order.id)).toHaveLength(1);
    expect((await orderOf(theirs.id, rival)).status).toBe('payment_pending');
    expect((await seatStates()).slice(0, 2)).toEqual(['available', 'held']);
  });

  it('refunds a payment for an order the buyer released', async () => {
    const order = await startOrder();
    await buyer.post(`/orders/${order.id}/release`);
    await api.webhook(paidEvent(order, provider.pay(order).paymentId));
    await jobs();
    expect(await orderOf(order.id)).toMatchObject({ status: 'refunded', closedReason: 'released' });
  });

  it('refunds only the second payment when an order is paid twice', async () => {
    const order = await buy();
    await api.webhook(paidEvent(order, provider.pay(order).paymentId));
    await jobs();
    expect((await orderOf(order.id)).status).toBe('confirmed');
    expect(await refundsOf(order.id)).toMatchObject([{ status: 'processed', reason: 'already_confirmed' }]);
    // Cancelling later must still refund the first one.
    await buyer.cancel(order.id);
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refunded');
    expect(await refundsMadeFor(order.id)).toHaveLength(2);
  });

  it.each([{ amountPaise: 100 }, { currency: 'USD' }])('refunds a wrong payment %j and sells nothing', async (wrong) => {
    const order = await startOrder();
    const { paymentId } = provider.pay({ ...order, ...wrong });
    await api.webhook(paidEvent(order, paymentId, wrong));
    expect((await orderOf(order.id)).status).toBe('payment_pending');
    expect((await seatStates())[0]).toBe('held');
    expect(await refundsOf(order.id)).toMatchObject([{ reason: 'wrong_amount', amount_paise: wrong.amountPaise ?? 50000 }]);
  });

  it('finds a payment nobody reported', async () => {
    const order = await startOrder();
    provider.pay(order);
    await jobs();
    expect((await orderOf(order.id)).status).toBe('payment_pending'); // too soon to ask
    await sql("UPDATE orders SET checkout_at = now() - interval '2 minutes' WHERE id = $1", [order.id]);
    provider.failNext = [{ call: 'listPayments' }];
    await jobs(); // the provider is down this time
    await sql("UPDATE orders SET checkout_at = now() - interval '1 hour', payment_checked_at = now() - interval '59 minutes' WHERE id = $1", [order.id]);
    await jobs();
    expect((await orderOf(order.id)).status).toBe('confirmed');
  });
});

describe('cancelling', () => {
  it('refunds in full and puts the seats back on sale', async () => {
    const order = await buy(event.seats.slice(0, 2));
    const res = await buyer.cancel(order.id);
    expect(res.body.order).toMatchObject({ status: 'refund_pending', canCancel: false });
    expect((await seatStates()).slice(0, 2)).toEqual(['available', 'available']);
    expect(await refundsOf(order.id)).toMatchObject([{ amount_paise: 100000, reason: 'cancelled_by_buyer' }]);
    expect((await rival.hold(event.id, [event.seats[0]])).status).toBe(201);
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refunded');
  });

  it('lets a cancelled seat be sold again', async () => {
    const first = await buy();
    await buyer.cancel(first.id);
    const second = await buy();
    expect((await orderOf(second.id)).status).toBe('confirmed');
  });

  it('refunds once when cancelled 10 times at once, with and without the same key', async () => {
    const order = await buy();
    const key = randomUUID();
    const same = await Promise.all(Array.from({ length: 5 }, () => buyer.cancel(order.id, key)));
    const different = await Promise.all(Array.from({ length: 5 }, () => buyer.cancel(order.id)));
    expect(same.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(different.map(code)).toEqual(Array(5).fill('INVALID_TRANSITION'));
    await Promise.all([jobs(), jobs(), jobs()]);
    expect(await refundsMadeFor(order.id)).toHaveLength(1);
  });

  it('is refused in the last 24 hours, before payment, and for other people', async () => {
    const order = await buy();
    expect((await rival.cancel(order.id)).status).toBe(404);
    const unpaid = await startOrder([event.seats[1]]);
    expect(code(await buyer.cancel(unpaid.id))).toBe('INVALID_TRANSITION');
    await sql("UPDATE events SET starts_at = now() + interval '23 hours' WHERE id = $1", [event.id]);
    expect(code(await buyer.cancel(order.id))).toBe('TOO_LATE_TO_CANCEL');
    expect(await orderOf(order.id)).toMatchObject({ status: 'confirmed', canCancel: false });
  });

  it('refunds everyone when the organizer cancels, even with less than 24 hours left', async () => {
    const paid = await buy();
    const unpaid = await startOrder([event.seats[1]]);
    await sql("UPDATE events SET starts_at = now() + interval '1 hour' WHERE id = $1", [event.id]);
    await api.organizer.post(`/events/${event.id}/cancel`);
    await jobs();
    expect(await orderOf(paid.id)).toMatchObject({ status: 'refunded', closedReason: 'event_cancelled' });
    expect((await orderOf(unpaid.id)).status).toBe('released');
    // The unpaid buyer's payment was already on its way.
    await api.webhook(paidEvent(unpaid, provider.pay(unpaid).paymentId));
    await jobs();
    expect((await orderOf(unpaid.id)).status).toBe('refunded');
  });
});

describe('refund failures', () => {
  async function cancelled() {
    const order = await buy();
    await buyer.cancel(order.id);
    return order;
  }

  it('does not refund twice when the provider\'s reply is lost', async () => {
    const order = await cancelled();
    provider.failNext = [{ call: 'createRefund:lostReply' }];
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refund_pending');
    await skipRefundWait(order.id);
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refunded');
    expect(await refundsMadeFor(order.id)).toHaveLength(1);
  });

  it('sends a refund once when 10 workers try at the same time', async () => {
    const order = await cancelled();
    const [{ id }] = await refundsOf(order.id);
    const before = provider.refundCalls;
    await Promise.all(Array.from({ length: 10 }, () => sendRefund(api.pool, provider, id)));
    expect(provider.refundCalls - before).toBe(1);
  });

  it('waits for the final answer, then ignores repeats and older news', async () => {
    provider.refundStatus = 'submitted';
    const order = await cancelled();
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refund_pending');
    const [made] = await refundsMadeFor(order.id);
    const news = (status) => api.webhook({
      eventId: randomUUID(), type: `refund.${status}`, payload: { refund: { ...made, status } },
    });
    await news('processed');
    await news('processed');
    await news('failed');
    expect((await orderOf(order.id)).status).toBe('refunded');
    expect(await refundsOf(order.id)).toMatchObject([{ status: 'processed' }]);
  });

  it('accepts the "processed" webhook even if it arrives before the provider\'s reply', async () => {
    const order = await cancelled();
    const [{ id }] = await refundsOf(order.id);
    const create = provider.createRefund;
    const spy = vi.spyOn(provider, 'createRefund').mockImplementationOnce(async (args) => {
      const made = await create(args);
      await api.webhook({ eventId: randomUUID(), type: 'refund.processed', payload: { refund: { ...made, status: 'processed' } } });
      return { ...made, status: 'submitted' };
    });
    await sendRefund(api.pool, provider, id);
    spy.mockRestore();
    expect((await orderOf(order.id)).status).toBe('refunded');
  });

  it('asks about a refund whose final webhook never came', async () => {
    provider.refundStatus = 'submitted';
    const order = await cancelled();
    await jobs();
    provider.settleRefunds('processed');
    await skipRefundWait(order.id);
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refunded');
  });

  it('stops after a rejection until a person retries it, then uses a new key', async () => {
    const order = await cancelled();
    provider.failNext = [{ call: 'createRefund', retryable: false }];
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refund_failed');
    await skipRefundWait(order.id);
    await jobs();
    expect(await refundsMadeFor(order.id)).toEqual([]);

    const [{ id }] = await refundsOf(order.id);
    await retryRefund(api.pool, id);
    await expect(retryRefund(api.pool, id)).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
    // Late news about the first try must not fail the second.
    await api.webhook({
      eventId: randomUUID(), type: 'refund.failed',
      payload: { refund: { providerRefundId: 'rfnd_old', refundKey: `${id}-1`, status: 'failed' } },
    });
    await jobs();
    expect((await orderOf(order.id)).status).toBe('refunded');
    expect((await refundsMadeFor(order.id))[0].refundKey).toBe(`${id}-2`);
  });
});

describe('races between money and seats', () => {
  it('always ends with one sale and every other payment refunded: 10 late payers, one seat', async () => {
    const payers = await api.buyers(10);
    const orders = [];
    for (const payer of payers) {
      const order = await startOrder([event.seats[0]], payer);
      await expire(order.id);
      orders.push(order);
    }
    await Promise.all(orders.map((o) => api.webhook(paidEvent(o, provider.pay(o).paymentId))));
    await jobs();
    const statuses = await Promise.all(orders.map(async (o, i) => (await orderOf(o.id, payers[i])).status));
    expect(statuses.sort()).toEqual(['confirmed', ...Array(9).fill('refunded')]);
  });

  it('never keeps money for a released order: release and payment at the same moment', async () => {
    const orders = [];
    for (const seat of event.seats.slice(0, 6)) orders.push(await startOrder([seat]));
    await Promise.all(orders.flatMap((o) => [
      buyer.post(`/orders/${o.id}/release`),
      applyPayment(api.pool, 'fake', { paymentId: randomUUID(), captured: true, currency: 'INR', ...o }),
    ]));
    for (const o of orders) {
      const { status } = await orderOf(o.id);
      const refunds = await refundsOf(o.id);
      expect(['confirmed', 'refund_pending']).toContain(status);
      expect(refunds).toHaveLength(status === 'confirmed' ? 0 : 1);
    }
  });

  it('refunds or releases everyone when the event is cancelled while payments arrive', async () => {
    const buyers = await api.buyers(15);
    const orders = await Promise.all(buyers.map((b, i) => startOrder([event.seats[i]], b)));
    await Promise.all([
      ...orders.map((o) => api.webhook(paidEvent(o, provider.pay(o).paymentId))),
      api.organizer.post(`/events/${event.id}/cancel`),
    ]);
    await jobs();
    const statuses = await Promise.all(orders.map(async (o, i) => (await orderOf(o.id, buyers[i])).status));
    expect(statuses).toEqual(Array(15).fill('refunded'));
    expect(await seatStates()).toEqual(Array(20).fill('available'));
  });
});

it('the database refuses a second payment that claims to have bought the same order', async () => {
  const order = await buy();
  await expect(sql(
    `INSERT INTO payments (order_id, provider, provider_payment_id, amount_paise, currency, applied)
     VALUES ($1, 'fake', 'pay_buggy', 50000, 'INR', true)`, [order.id],
  )).rejects.toMatchObject({ constraint: 'payments_one_applied_per_order' });
});

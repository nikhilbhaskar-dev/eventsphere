import { randomUUID } from 'node:crypto';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import QRCode from 'qrcode';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useApi } from '../../api/test/helpers.js';
import { createTicketCode, readTicketCode } from '../../api/src/modules/tickets/code.js';
import { createTicketPdf } from '../../api/src/modules/tickets/pdf.js';
import { issueTickets } from '../../api/src/modules/tickets/service.js';
import { enqueue, relayOutbox, TOPICS } from '../../api/src/outbox.js';
import { handleMessage } from '../src/handlers.js';

const api = useApi({ connections: 25 });
let buyer;
let gate;
let event;

beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // failures below are expected and logged
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  api.queue.down = false;
  api.queue.waiting.length = 0;
  api.queue.delayed.length = 0;
  api.provider.failNext = [];
  [buyer, gate] = await api.buyers(2);
  event = await api.eventOnSale();
  await api.organizer.post(`/events/${event.id}/staff`, { email: gate.user.email });
});

const code = (res) => res.body.error?.code;
const sql = async (text, values) => (await api.pool.query(text, values)).rows;
const orderOf = async (id, who = buyer) => (await who.get(`/orders/${id}`)).body.order;
const ticketsOf = async (id, who = buyer) => (await who.get(`/orders/${id}/tickets`)).body.tickets;
const emailsTo = (who) => api.emails.filter((m) => m.to.address === who.user.email);
const scan = (ticketCode, { who = gate, at = event.id } = {}) => who.post(`/events/${at}/check-ins`, { code: ticketCode });
const confirmed = (orderId) => JSON.stringify({ topic: TOPICS.ORDER_CONFIRMED, payload: { orderId } });

async function startOrder(seats, who = buyer, at = event.id) {
  const { id } = (await who.hold(at, seats)).body.order;
  return { id, ...(await who.checkout(id)).body.checkout };
}
async function buy(seats = [event.seats[0]], who = buyer, at = event.id) {
  const order = await startOrder(seats, who, at);
  await who.post(`/orders/${order.id}/verify-payment`, api.provider.pay(order));
  return order.id;
}
async function buyTicket(...args) {
  const id = await buy(...args);
  await api.work();
  return { id, ticket: (await ticketsOf(id, args[1]))[0] };
}

describe('outbox', () => {
  it('saves the message with the sale, and loses nothing while the queue is down', async () => {
    const id = await buy(event.seats.slice(0, 2));
    api.queue.down = true;
    await expect(api.work()).rejects.toThrow('queue is down');
    expect(await ticketsOf(id)).toEqual([]);
    api.queue.down = false;
    await api.work();
    expect(await ticketsOf(id)).toHaveLength(2);
    expect(emailsTo(buyer)).toHaveLength(1);
  });

  it('saves no message if the change is undone', async () => {
    const marker = randomUUID();
    const client = await api.pool.connect();
    await client.query('BEGIN');
    await enqueue(client, TOPICS.ORDER_CONFIRMED, [{ orderId: marker }]);
    await client.query('ROLLBACK');
    client.release();
    expect(await sql("SELECT 1 FROM outbox WHERE payload->>'orderId' = $1", [marker])).toEqual([]);
  });

  it('sends each message once when several processes relay together', async () => {
    const marker = randomUUID();
    await enqueue(api.pool, 'test', Array.from({ length: 45 }, (_, n) => ({ marker, n })));
    const sent = [];
    const slowQueue = {
      send: async (messages) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        sent.push(...messages);
        return messages.map((m) => m.id);
      },
    };
    await Promise.all(Array.from({ length: 5 }, () => relayOutbox(api.pool, slowQueue)));
    const mine = sent.filter((m) => m.body.includes(marker));
    expect(mine).toHaveLength(45);
    expect(new Set(mine.map((m) => m.id)).size).toBe(45);
  });

  it('keeps only the messages the queue refused', async () => {
    const marker = randomUUID();
    await enqueue(api.pool, 'test', [{ marker, n: 0 }, { marker, n: 1 }]);
    await expect(relayOutbox(api.pool, { send: async (m) => m.slice(0, -1).map((x) => x.id) })).rejects.toThrow('refused');
    expect(await sql("SELECT payload->'n' AS n FROM outbox WHERE payload->>'marker' = $1 AND published_at IS NULL", [marker])).toEqual([{ n: 1 }]);
    await relayOutbox(api.pool, { send: async (m) => m.map((x) => x.id) });
  });

  it('delivers tickets for an order that only the worker found to be paid', async () => {
    const order = await startOrder([event.seats[0]]);
    api.provider.pay(order); // no callback, no webhook
    await api.work({ delayed: true });
    expect((await orderOf(order.id)).status).toBe('confirmed');
    expect(await ticketsOf(order.id)).toHaveLength(1);
  });
});

describe('issuing tickets', () => {
  it('makes one ticket per seat, a PDF and one email, however often the message arrives', async () => {
    const id = await buy(event.seats.slice(0, 3));
    await Promise.allSettled(Array.from({ length: 10 }, () => handleMessage(api, confirmed(id))));
    await api.work();
    await handleMessage(api, confirmed(id));
    expect(await ticketsOf(id)).toHaveLength(3);
    const emails = emailsTo(buyer);
    expect(emails).toHaveLength(1);
    expect(emails[0].text).toContain('Floor, row A, seat 1');
    expect(emails[0].attachments[0].content.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('continues after a crash at any step without repeating the finished ones', async () => {
    const id = await buy();
    const put = vi.spyOn(api.storage, 'put').mockRejectedValueOnce(new Error('storage down'));
    expect(await api.work()).toBe(1);
    const send = vi.spyOn(api.mailer, 'send').mockRejectedValueOnce(new Error('mail server down'));
    expect(await api.work()).toBe(1);
    expect(emailsTo(buyer)).toHaveLength(0);
    expect(await api.work()).toBe(0);
    expect(await ticketsOf(id)).toHaveLength(1);
    expect(emailsTo(buyer)).toHaveLength(1);
    put.mockRestore();
    send.mockRestore();
  });

  it('keeps the message while another worker is sending the email', async () => {
    const id = await buy();
    // A worker claimed the email and then crashed.
    await sql('INSERT INTO email_log (dedupe_key, claimed_at) VALUES ($1, now())', [`order-confirmed:${id}`]);
    expect(await api.work()).toBe(1);
    await sql("UPDATE email_log SET claimed_at = now() - interval '2 minutes' WHERE dedupe_key = $1", [`order-confirmed:${id}`]);
    expect(await api.work()).toBe(0);
    expect(emailsTo(buyer)).toHaveLength(1);
  });

  it('makes no tickets for an order that was cancelled first', async () => {
    const id = await buy();
    await buyer.cancel(id);
    await api.work();
    expect(await sql('SELECT 1 FROM tickets WHERE order_id = $1', [id])).toEqual([]);
    expect(emailsTo(buyer)).toHaveLength(0);
  });

  it('never leaves a valid ticket when issuing and cancelling happen together', async () => {
    const ids = [];
    for (const seat of event.seats.slice(0, 6)) ids.push(await buy([seat]));
    await Promise.all(ids.flatMap((id) => [issueTickets(api.pool, id), buyer.cancel(id)]));
    expect(await sql("SELECT 1 FROM tickets WHERE order_id = ANY($1) AND status = 'valid'", [ids])).toEqual([]);
  });

  it('shows and downloads tickets only for their owner', async () => {
    const { id } = await buyTicket();
    expect((await gate.get(`/orders/${id}/tickets`)).status).toBe(404);
    const download = (who) => fetch(`${api.url}/orders/${id}/tickets.pdf`, { headers: { cookie: who.getCookie() } });
    expect((await download(gate)).status).toBe(404);
    const res = await download(buyer);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    await buyer.cancel(id);
    expect((await download(buyer)).status).toBe(404);
  });
});

describe('ticket codes', () => {
  const secret = 's'.repeat(32);
  it('accepts only codes made with our secret, unchanged', () => {
    const id = randomUUID();
    const real = createTicketCode(id, secret);
    expect(readTicketCode(` ${real}\n`, secret)).toBe(id);
    const [version, , signature] = real.split('.');
    for (const fake of [
      '', 'hello', id, `${version}.${id}`, `${version}.${id}.`, `${version}.${randomUUID()}.${signature}`,
      createTicketCode(id, 'x'.repeat(32)), `${real}.more`, `ES2.${id}.${signature}`, `${version}.not-an-id.${signature}`,
    ]) expect(readTicketCode(fake, secret), fake).toBeNull();
  });

  it('draws a code that a scanner reads back exactly', async () => {
    const text = createTicketCode(randomUUID(), secret);
    const { data, width, height } = PNG.sync.read(await QRCode.toBuffer(text, { errorCorrectionLevel: 'M', margin: 2, width: 600 }));
    expect(jsQR(new Uint8ClampedArray(data), width, height).data).toBe(text);
  });

  it('makes one PDF page per ticket, even with a title the PDF font cannot draw', async () => {
    const pdf = await createTicketPdf({
      title: 'संगीत संध्या', venue: 'Hall', startsAt: new Date(),
      tickets: [{ code: 'a', seat: 'A1' }, { code: 'b', seat: 'A2' }],
    });
    expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(2);
  });
});

describe('check-in', () => {
  it('lets a ticket in once, and says when it was used', async () => {
    const { ticket } = await buyTicket();
    const first = await scan(ticket.code);
    expect(first).toMatchObject({ status: 200, body: { ticket: { seat: 'Floor, row A, seat 1', name: 'Buyer' } } });
    const second = await scan(ticket.code);
    expect(second.status).toBe(409);
    expect(second.body.error).toMatchObject({ code: 'ALREADY_CHECKED_IN' });
    expect(JSON.stringify(second.body)).toContain(first.body.ticket.checkedInAt);
  });

  it('lets exactly one of 20 scans in when they happen at once', async () => {
    const { ticket } = await buyTicket();
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => scan(ticket.code, { who: i % 2 ? gate : api.organizer })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => code(r) === 'ALREADY_CHECKED_IN')).toHaveLength(19);
  });

  it('refuses forged codes, other events, cancelled tickets and people who are not staff', async () => {
    const { id, ticket } = await buyTicket();
    expect(code(await scan(`${ticket.code.slice(0, -2)}xx`))).toBe('NOT_A_TICKET');
    expect(code(await scan(''))).toBe('INVALID_INPUT');
    expect((await scan(ticket.code, { who: buyer })).status).toBe(404);

    const other = await api.eventOnSale();
    expect((await scan(ticket.code, { at: other.id })).status).toBe(404); // staff of the first event only
    const wrong = await scan(ticket.code, { at: other.id, who: api.organizer });
    expect(code(wrong)).toBe('WRONG_EVENT');
    expect(JSON.stringify(wrong.body)).not.toContain('Buyer');

    await buyer.cancel(id);
    expect(code(await scan(ticket.code))).toBe('TICKET_VOID');
  });

  it('stops working for staff who were removed', async () => {
    const { ticket } = await buyTicket();
    await api.organizer.delete(`/events/${event.id}/staff/${gate.user.id}`);
    expect((await scan(ticket.code)).status).toBe(404);
    expect((await gate.get('/gate/events')).body.events).toEqual([]);
  });

  it('gives the seat a new ticket after a resale, and the old one stays cancelled', async () => {
    const old = await buyTicket();
    await buyer.cancel(old.id);
    const [next] = await api.buyers(1);
    const fresh = await buyTicket([event.seats[0]], next);
    expect(code(await scan(old.ticket.code))).toBe('TICKET_VOID');
    expect((await scan(fresh.ticket.code)).status).toBe(200);
  });

  it('blocks cancelling after check-in, unless the organizer cancels the event', async () => {
    const { id, ticket } = await buyTicket();
    expect((await orderOf(id)).canCancel).toBe(true);
    await scan(ticket.code);
    expect((await orderOf(id)).canCancel).toBe(false);
    expect(code(await buyer.cancel(id))).toBe('ALREADY_CHECKED_IN');
    expect((await orderOf(id)).status).toBe('confirmed');
    await api.organizer.post(`/events/${event.id}/cancel`);
    await api.work();
    expect((await orderOf(id)).status).toBe('refunded');
  });

  it('never lets someone in and refunds them too: scan and cancel at the same moment', async () => {
    const orders = [];
    for (const seat of event.seats.slice(0, 6)) orders.push(await buyTicket([seat]));
    const results = await Promise.all(orders.map(({ id, ticket }) => Promise.all([scan(ticket.code), buyer.cancel(id)])));
    for (const [entry, cancel] of results) {
      expect([entry.status, cancel.status].sort()).toEqual([200, 409]);
    }
  });

  it('shows staff their events and how many people came in', async () => {
    const { ticket } = await buyTicket(event.seats.slice(0, 2));
    await scan(ticket.code);
    expect((await gate.get('/gate/events')).body.events).toMatchObject([{ id: event.id, ticketCount: 2, checkedInCount: 1 }]);
    expect((await gate.get('/auth/me')).body.user.isStaff).toBe(true);
    expect((await buyer.get('/auth/me')).body.user.isStaff).toBe(false);
  });
});

describe('maintenance', () => {
  const lapse = (id) => sql(
    `WITH o AS (UPDATE orders SET hold_expires_at = now() - interval '5 minutes' WHERE id = $1)
     UPDATE seats SET hold_expires_at = now() - interval '5 minutes' WHERE order_id = $1`, [id],
  );
  const stored = async (id) => (await sql('SELECT status FROM orders WHERE id = $1', [id]))[0].status;

  it('marks ended holds as expired without touching a seat someone else took', async () => {
    const mine = await startOrder(event.seats.slice(0, 2));
    await lapse(mine.id);
    const [rival] = await api.buyers(1);
    const theirs = await startOrder([event.seats[0]], rival);
    const open = await startOrder([event.seats[5]]);
    await api.maintain();
    expect([await stored(mine.id), await stored(theirs.id), await stored(open.id)]).toEqual(['expired', 'payment_pending', 'payment_pending']);
    const seats = await sql('SELECT id, state, order_id FROM seats WHERE id = ANY($1) ORDER BY id', [event.seats.slice(0, 2)]);
    expect(seats).toMatchObject([{ state: 'held', order_id: theirs.id }, { state: 'available', order_id: null }]);
  });

  it('still confirms a late payment for an order already marked expired', async () => {
    const order = await startOrder([event.seats[0]]);
    await lapse(order.id);
    await api.maintain();
    expect(await stored(order.id)).toBe('expired');
    await buyer.post(`/orders/${order.id}/verify-payment`, api.provider.pay(order));
    expect(await stored(order.id)).toBe('confirmed');
  });

  it('sends a refund whose message was lost', async () => {
    const id = await buy();
    await api.work();
    await buyer.cancel(id);
    await sql("DELETE FROM outbox WHERE topic = 'refund.requested' AND published_at IS NULL");
    await api.work();
    expect(await stored(id)).toBe('refund_pending');
    await sql("UPDATE refunds SET created_at = now() - interval '20 minutes' WHERE payment_id IN (SELECT id FROM payments WHERE order_id = $1)", [id]);
    await api.maintain();
    expect(await stored(id)).toBe('refunded');
  });

  it('deletes old rows only', async () => {
    const ids = async () => (await sql("SELECT payload->>'k' AS k FROM outbox WHERE topic = 'old-test' ORDER BY id")).map((r) => r.k);
    await sql(`INSERT INTO outbox (topic, payload, published_at) VALUES
      ('old-test', '{"k":"old"}', now() - interval '8 days'), ('old-test', '{"k":"recent"}', now())`);
    await api.maintain();
    expect(await ids()).toEqual(['recent']);
  });
});

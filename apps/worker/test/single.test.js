// Everything in one process: jobs in Postgres, no file storage and no email.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useApi } from '../../api/test/helpers.js';
import { enqueue, relayOutbox } from '../../api/src/outbox.js';
import { createPostgresQueue } from '../../api/src/postgres-queue.js';
import { workThroughJobs } from '../src/work.js';

const api = useApi({ connections: 25, storage: null });
let deps;
let queue;
let buyer;
let event;

beforeAll(() => {
  queue = createPostgresQueue(api.pool);
  deps = { ...api, queue, storage: null, mailer: null };
});
beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // failures below are expected and logged
  await api.pool.query('DELETE FROM jobs');
  await api.pool.query('DELETE FROM outbox');
  [buyer] = await api.buyers(1);
  event = await api.eventOnSale();
});

const jobs = async () => (await api.pool.query('SELECT id, attempts FROM jobs ORDER BY id')).rows;
const makeDue = () => api.pool.query('UPDATE jobs SET available_at = now()');
const add = (n, options) => enqueue(api.pool, 'test', Array.from({ length: n }, (_, i) => ({ i })), options);
const ticketsOf = async (id) => (await buyer.get(`/orders/${id}/tickets`)).body.tickets;

async function buy(seats = [event.seats[0]]) {
  const { id } = (await buyer.hold(event.id, seats)).body.order;
  await buyer.post(`/orders/${id}/verify-payment`, api.provider.pay((await buyer.checkout(id)).body.checkout));
  return id;
}
const download = (id, who = buyer) => fetch(`${api.url}/orders/${id}/tickets.pdf`, { headers: { cookie: who.getCookie() } });

describe('one process', () => {
  it('turns a sale into tickets, and makes the PDF when asked', async () => {
    const id = await buy(event.seats.slice(0, 2));
    expect((await download(id)).status).toBe(404); // no tickets yet
    await workThroughJobs(deps);
    expect(await ticketsOf(id)).toHaveLength(2);
    const file = await download(id);
    expect(file.headers.get('content-type')).toBe('application/pdf');
    expect(Buffer.from(await file.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    const [stranger] = await api.buyers(1);
    expect((await download(id, stranger)).status).toBe(404);
    await buyer.cancel(id);
    expect((await download(id)).status).toBe(404);
    expect((await jobs()).filter((j) => j.attempts > 0)).toEqual([]);
  });

  it('refunds a cancelled order', async () => {
    const id = await buy();
    await workThroughJobs(deps);
    await buyer.cancel(id);
    await workThroughJobs(deps);
    expect((await buyer.get(`/orders/${id}`)).body.order.status).toBe('refunded');
  });

  it('does a job again if the server stopped in the middle of it', async () => {
    const id = await buy();
    await relayOutbox(api.pool, queue);
    await queue.receive(); // taken, and then the server stops
    await workThroughJobs(deps);
    expect(await ticketsOf(id)).toEqual([]);
    await makeDue();
    await workThroughJobs(deps);
    expect(await ticketsOf(id)).toHaveLength(1);
  });
});

describe('the Postgres queue', () => {
  it('gives each job to one taker', async () => {
    await add(45);
    await relayOutbox(api.pool, queue);
    const taken = (await Promise.all(Array.from({ length: 12 }, () => queue.receive()))).flat();
    expect(taken).toHaveLength(45);
    expect(new Set(taken.map((t) => t.id)).size).toBe(45);
  });

  it('hides a taken job, waits longer each time, and stops after five tries', async () => {
    await add(1);
    await relayOutbox(api.pool, queue);
    const waits = [];
    for (let i = 0; i < 5; i += 1) {
      expect(await queue.receive()).toHaveLength(1);
      expect(await queue.receive()).toHaveLength(0);
      const { rows } = await api.pool.query("SELECT round(extract(epoch FROM available_at - now()) / 60)::int AS m FROM jobs");
      waits.push(rows[0].m);
      await makeDue();
    }
    expect(waits).toEqual([1, 2, 4, 8, 16]);
    expect(await queue.receive()).toHaveLength(0);
    expect(await jobs()).toMatchObject([{ attempts: 5 }]); // kept for a person to look at
  });

  it('does not hand out a delayed job early', async () => {
    await add(1, { delaySeconds: 600 });
    await relayOutbox(api.pool, queue);
    expect(await queue.receive()).toHaveLength(0);
    await makeDue();
    expect(await queue.receive()).toHaveLength(1);
  });

  it('moves a message completely or not at all', async () => {
    await add(3);
    const failing = { send: async (messages, tx) => { await queue.send(messages, tx); throw new Error('stopped'); } };
    await expect(relayOutbox(api.pool, failing)).rejects.toThrow('stopped');
    expect(await jobs()).toEqual([]);
    await relayOutbox(api.pool, queue);
    expect(await jobs()).toHaveLength(3);
  });
});

import { setTimeout as wait } from 'node:timers/promises';
import { createClient } from 'redis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPass, isValidPass } from '../src/modules/waiting-room/pass.js';
import { inDays, useApi } from './helpers.js';
import { TEST_REDIS_URL } from './test-database.js';

const client = createClient({ url: TEST_REDIS_URL });
let redisIsUp = true;
/** The real Redis, with a switch to make it fail. */
const redis = {
  get isReady() { return redisIsUp; },
  multi: () => client.multi(),
  eval: (...args) => client.eval(...args),
  zRem: (...args) => client.zRem(...args),
  zCard: (...args) => client.zCard(...args),
  zCount: (...args) => client.zCount(...args),
};
const api = useApi({ redis, connections: 25 });
const keysOf = (event) => client.keys(`room:{${event.id}}:*`);
const events = [];

beforeAll(() => client.connect());
afterAll(async () => {
  for (const event of events) {
    const keys = await keysOf(event);
    if (keys.length > 0) await client.del(keys);
  }
  await client.close();
});
beforeEach(() => {
  redisIsUp = true;
  api.config.waitingRoom = { maxActive: 100, batchSize: 100, batchMs: 0, passMs: 60_000, absentMs: 60_000 };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

async function rushedEvent(details = {}) {
  const event = await api.eventOnSale({ waitingRoomEnabled: true, ...details });
  events.push(event);
  return event;
}
const visit = async (event, who) => (await who.post(`/events/${event.id}/queue`)).body;
const code = (res) => res.body.error?.code;
const openSale = (event) => api.pool.query("UPDATE events SET sale_starts_at = now() - interval '1 second' WHERE id = $1", [event.id]);
const inMinutes = (n) => new Date(Date.now() + n * 60_000).toISOString();

describe('the line', () => {
  it('keeps the order people joined in, and lets the first ones in when sales open', async () => {
    const event = await rushedEvent({ saleStartsAt: inMinutes(10) });
    const people = await api.buyers(8);
    for (const [i, person] of people.entries()) {
      expect(await visit(event, person)).toEqual({ state: 'waiting', position: i + 1, total: i + 1, saleOpen: false });
    }
    expect((await visit(event, people[1])).position).toBe(2); // asking again changes nothing
    api.config.waitingRoom.batchSize = 3;
    api.config.waitingRoom.batchMs = 60_000;
    await openSale(event);
    // The last person asks first. That moves the line, but does not help them.
    expect(await visit(event, people[7])).toMatchObject({ state: 'waiting', position: 5, total: 5 });
    const states = [];
    for (const person of people) states.push((await visit(event, person)).state);
    expect(states).toEqual([...Array(3).fill('admitted'), ...Array(5).fill('waiting')]);
  });

  it('gives 60 people who join at once 60 different places', async () => {
    const event = await rushedEvent({ saleStartsAt: inMinutes(10) });
    const people = await api.buyers(60);
    await Promise.all(people.map((p) => visit(event, p)));
    const places = await Promise.all(people.map(async (p) => (await visit(event, p)).position));
    expect(places.sort((a, b) => a - b)).toEqual(Array.from({ length: 60 }, (_, i) => i + 1));
  });

  it('never lets in more than the limit, even with 60 requests at once', async () => {
    const event = await rushedEvent();
    api.config.waitingRoom.maxActive = 7;
    const people = await api.buyers(60);
    await Promise.all(people.map((p) => visit(event, p)));
    const states = await Promise.all(people.map(async (p) => (await visit(event, p)).state));
    expect(states.filter((s) => s === 'admitted')).toHaveLength(7);
  });

  it('gives an unused turn to the next person when it ends', async () => {
    const event = await rushedEvent();
    Object.assign(api.config.waitingRoom, { maxActive: 1, passMs: 300 });
    const [first, second] = await api.buyers(2);
    expect((await visit(event, first)).state).toBe('admitted');
    expect((await visit(event, second)).state).toBe('waiting');
    await wait(350);
    expect((await visit(event, second)).state).toBe('admitted');
    expect((await visit(event, first)).state).toBe('waiting');
  });

  it('skips people who closed the page', async () => {
    const event = await rushedEvent({ saleStartsAt: inMinutes(10) });
    Object.assign(api.config.waitingRoom, { maxActive: 1, absentMs: 300 });
    const [gone, here, last] = await api.buyers(3);
    for (const p of [gone, here, last]) await visit(event, p);
    await wait(350);
    await visit(event, here);
    await openSale(event);
    await visit(event, last);
    expect((await visit(event, here)).state).toBe('admitted');
    expect(await visit(event, gone)).toMatchObject({ state: 'waiting', position: 2 }); // back of the line
  });

  it('answers clearly when there is no line to join', async () => {
    const [person] = await api.buyers(1);
    const join = (id, who = person) => who.post(`/events/${id}/queue`);
    expect(code(await join((await api.eventOnSale()).id))).toBe('NO_WAITING_ROOM');
    expect(code(await join((await rushedEvent({ saleStartsAt: inDays(1) })).id))).toBe('LINE_NOT_OPEN');
    const event = await rushedEvent();
    expect((await join(event.id, api.browser())).status).toBe(401);
    await api.organizer.post(`/events/${event.id}/cancel`);
    expect(code(await join(event.id))).toBe('EVENT_CANCELLED');
  });
});

describe('the pass', () => {
  it('is needed to hold seats, and works only for its owner, its event and its time', async () => {
    const [event, other] = [await rushedEvent(), await rushedEvent()];
    const [owner, thief] = await api.buyers(2);
    const { pass } = await visit(event, owner);
    const hold = (who, at, p) => who.hold(at.id, [at.seats[0]], undefined, p);
    const { ticketSecret } = api.config;
    const claim = { eventId: event.id, userId: owner.user.id };
    for (const [who, at, p] of [
      [owner, event, undefined], [thief, event, pass], [owner, other, pass], [owner, event, `${pass}x`],
      [owner, event, createPass({ ...claim, until: Date.now() - 1 }, ticketSecret)],
      [owner, event, createPass({ ...claim, until: Date.now() + 9999 }, 'x'.repeat(40))],
      [owner, event, pass.replace(/^\d/, '9')], // a later time with the old signature
    ]) expect(code(await hold(who, at, p)), String(p)).toBe('QUEUE_PASS_REQUIRED');
    expect((await hold(owner, event, pass)).status).toBe(201);
  });

  it('cannot be swapped with a ticket code', () => {
    const claim = { eventId: 'a', userId: 'b' };
    expect(isValidPass('ES1.x.y', claim, 's')).toBe(false);
    expect(isValidPass(undefined, claim, 's')).toBe(false);
  });

  it('is given back once seats are held, so the next person comes in', async () => {
    const event = await rushedEvent();
    api.config.waitingRoom.maxActive = 1;
    const [first, second] = await api.buyers(2);
    const { pass } = await visit(event, first);
    expect((await visit(event, second)).state).toBe('waiting');
    await first.hold(event.id, [event.seats[0]], undefined, pass);
    await vi.waitFor(async () => expect((await visit(event, second)).state).toBe('admitted'));
  });
});

describe('when Redis fails', () => {
  it('pauses new entries, but people already in can still book', async () => {
    const event = await rushedEvent();
    const [inside, outside] = await api.buyers(2);
    const { pass } = await visit(event, inside);
    redisIsUp = false;
    expect(await outside.post(`/events/${event.id}/queue`)).toMatchObject({ status: 503, body: { error: { code: 'WAITING_ROOM_PAUSED' } } });
    expect((await inside.hold(event.id, [event.seats[0]], undefined, pass)).status).toBe(201);
    expect(code(await outside.hold(event.id, [event.seats[1]]))).toBe('QUEUE_PASS_REQUIRED');
  });

  it('says the same if it fails in the middle of a request', async () => {
    const event = await rushedEvent();
    const [person] = await api.buyers(1);
    const spy = vi.spyOn(redis, 'eval').mockRejectedValueOnce(new Error('connection lost'));
    expect((await person.post(`/events/${event.id}/queue`)).status).toBe(503);
    spy.mockRestore();
  });

  it('lets people rejoin by themselves if it loses its data', async () => {
    const event = await rushedEvent({ saleStartsAt: inMinutes(10) });
    const [person] = await api.buyers(1);
    await visit(event, person);
    await client.del(await keysOf(event));
    expect(await visit(event, person)).toMatchObject({ state: 'waiting', position: 1 });
  });
});

describe('dashboard', () => {
  it('counts sales, money, refunds, check-ins and the line', async () => {
    const event = await rushedEvent({ pricePaise: 50000 });
    const [a, b, c] = await api.buyers(3);
    const seat = (i) => [event.seats[i]];
    async function buy(who, seats) {
      const { pass } = await visit(event, who);
      const { id } = (await who.hold(event.id, seats, undefined, pass)).body.order;
      const { checkout } = (await who.checkout(id)).body;
      await who.post(`/orders/${id}/verify-payment`, api.provider.pay(checkout));
      return id;
    }
    const kept = await buy(a, event.seats.slice(0, 2));
    const cancelled = await buy(b, seat(3));
    const { pass } = await visit(event, c);
    await c.hold(event.id, seat(4), undefined, pass);
    await api.work();
    const { tickets } = (await a.get(`/orders/${kept}/tickets`)).body;
    await api.organizer.post(`/events/${event.id}/check-ins`, { code: tickets[0].code });
    await b.cancel(cancelled);
    const read = async () => (await api.organizer.get(`/events/${event.id}/dashboard`)).body;

    expect(await read()).toMatchObject({
      seats: { total: 20, sold: 2, held: 1 }, revenuePaise: 100000, orderCount: 1,
      refunds: { donePaise: 0, pendingPaise: 50000, failedPaise: 0 },
      tickets: { total: 2, checkedIn: 1 },
      tiers: [{ name: 'All', seats: 20, sold: 2, held: 1, revenuePaise: 100000 }],
    });
    await api.work();
    expect((await read()).refunds).toEqual({ donePaise: 50000, pendingPaise: 0, failedPaise: 0 });

    api.config.waitingRoom.maxActive = 0;
    const [waiting] = await api.buyers(1);
    await visit(event, waiting);
    expect((await read()).waitingRoom.waiting).toBe(1);
    redisIsUp = false;
    expect(await read()).toMatchObject({ waitingRoom: null, revenuePaise: 100000 });
  });

  it('is only for the event\'s own organizer', async () => {
    const event = await api.eventOnSale();
    const other = await api.signUp('organizer');
    const [buyer] = await api.buyers(1);
    expect((await other.get(`/events/${event.id}/dashboard`)).status).toBe(404);
    expect((await buyer.get(`/events/${event.id}/dashboard`)).status).toBe(403);
  });
});

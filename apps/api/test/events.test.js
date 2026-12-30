import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { eventInput, inDays, seatMapInput, useApi } from './helpers.js';

const api = useApi();
let organizer;
let rival;
let attendee;

beforeAll(async () => {
  [organizer, rival, attendee] = await Promise.all([
    api.signUp('organizer'), api.signUp('organizer'), api.signUp(),
  ]);
});

async function draft(over) {
  const res = await organizer.post('/events', eventInput(over));
  expect(res.status).toBe(201);
  return res.body.event;
}
async function published() {
  const event = await draft();
  await organizer.put(`/events/${event.id}/seat-map`, seatMapInput());
  expect((await organizer.post(`/events/${event.id}/publish`)).status).toBe(200);
  return event;
}

describe('creating and publishing', () => {
  it('goes from draft to public listing with its seats', async () => {
    const event = await draft();
    expect(event).toMatchObject({ status: 'draft', maxSeatsPerUser: 6, organizerId: organizer.user.id });
    const map = await organizer.put(`/events/${event.id}/seat-map`, seatMapInput());
    expect(map.body).toEqual({ seatCount: 40 });
    await organizer.post(`/events/${event.id}/publish`);

    const list = await api.browser().get('/events');
    expect(list.body.events.find((e) => e.id === event.id)).toMatchObject({ seatCount: 40, fromPaise: 50000 });
    const seats = await api.browser().get(`/events/${event.id}/seats`);
    expect(seats.body.tiers.map((t) => t.pricePaise)).toEqual([100000, 50000]);
    expect(seats.body.seats).toHaveLength(40);
    expect(seats.body.seats.every((s) => s.state === 'available')).toBe(true);
    const ids = seats.body.seats.map((s) => s.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  it('will not publish without seats or after the start time', async () => {
    const empty = await draft();
    expect((await organizer.post(`/events/${empty.id}/publish`)).body.error.code).toBe('NO_SEATS');
    const past = await draft({ startsAt: inDays(-1), saleStartsAt: inDays(-2) });
    await organizer.put(`/events/${past.id}/seat-map`, seatMapInput());
    expect((await organizer.post(`/events/${past.id}/publish`)).body.error.code).toBe('EVENT_IN_PAST');
  });

  it('locks details, prices and seats once published', async () => {
    const { id } = await published();
    for (const res of [
      await organizer.patch(`/events/${id}`, { title: 'New' }),
      await organizer.put(`/events/${id}/seat-map`, seatMapInput()),
      await organizer.post(`/events/${id}/publish`),
    ]) expect(res).toMatchObject({ status: 409, body: { error: { code: 'EVENT_LOCKED' } } });
  });

  it('replaces the old seat map completely', async () => {
    const { id } = await draft();
    await organizer.put(`/events/${id}/seat-map`, seatMapInput());
    await organizer.put(`/events/${id}/seat-map`, {
      tiers: [{ name: 'Only', pricePaise: 100 }],
      sections: [{ name: 'Floor', tier: 'Only', rows: 1, seatsPerRow: 3 }],
    });
    const { body } = await organizer.get(`/events/${id}/seats`);
    expect(body.seats.map((s) => s.section)).toEqual(['Floor', 'Floor', 'Floor']);
    expect(body.tiers).toHaveLength(1);
  });

  it('never publishes a half-replaced map when saving and publishing race', async () => {
    const { id } = await draft();
    await organizer.put(`/events/${id}/seat-map`, seatMapInput());
    await Promise.all([
      organizer.post(`/events/${id}/publish`),
      organizer.put(`/events/${id}/seat-map`, seatMapInput()),
      organizer.put(`/events/${id}/seat-map`, seatMapInput()),
    ]);
    const { body } = await api.browser().get(`/events/${id}/seats`);
    expect(body.seats).toHaveLength(40);
  });

  it('checks a changed date against the saved one', async () => {
    const { id } = await draft();
    const bad = await organizer.patch(`/events/${id}`, { startsAt: inDays(0.5) });
    expect(bad.body.error.details[0].path).toBe('saleStartsAt');
    expect((await organizer.patch(`/events/${id}`, { title: 'Renamed' })).body.event.title).toBe('Renamed');
  });

  it('cancels once, stays visible by link, and leaves the listing', async () => {
    const { id } = await published();
    for (let i = 0; i < 2; i += 1) {
      expect((await organizer.post(`/events/${id}/cancel`)).body.event.status).toBe('cancelled');
    }
    expect((await api.browser().get(`/events/${id}`)).status).toBe(200);
    expect((await api.browser().get('/events')).body.events.some((e) => e.id === id)).toBe(false);
  });
});

describe('who can do what', () => {
  it('lets only organizers create events', async () => {
    expect((await api.browser().post('/events', eventInput())).status).toBe(401);
    expect((await attendee.post('/events', eventInput())).status).toBe(403);
  });

  it('hides drafts from everyone but their organizer', async () => {
    const { id } = await draft();
    for (const b of [api.browser(), attendee, rival]) {
      expect((await b.get(`/events/${id}`)).status).toBe(404);
      expect((await b.get(`/events/${id}/seats`)).status).toBe(404);
    }
    expect((await organizer.get(`/events/${id}`)).status).toBe(200);
  });

  it('stops one organizer from touching another organizer\'s event', async () => {
    const { id } = await published();
    const attempts = [
      rival.patch(`/events/${id}`, { title: 'Mine' }),
      rival.put(`/events/${id}/seat-map`, seatMapInput()),
      rival.post(`/events/${id}/publish`),
      rival.post(`/events/${id}/cancel`),
      rival.get(`/events/${id}/staff`),
      rival.post(`/events/${id}/staff`, { email: rival.email }),
      rival.delete(`/events/${id}/staff/${attendee.user.id}`),
    ];
    for (const res of await Promise.all(attempts)) expect(res.status).toBe(404);
    expect((await organizer.get(`/events/${id}`)).body.event.status).toBe('published');
    expect((await rival.get('/events/mine')).body.events).toEqual([]);
  });

  it('refuses fields the client must not set', async () => {
    const res = await organizer.post('/events', { ...eventInput(), status: 'published' });
    expect(res.status).toBe(400);
  });

  it('adds and removes gate staff for one event', async () => {
    const { id } = await draft();
    const add = () => organizer.post(`/events/${id}/staff`, { email: attendee.email });
    expect((await add()).status).toBe(201);
    expect((await add()).status).toBe(201);
    expect((await organizer.get(`/events/${id}/staff`)).body.staff).toHaveLength(1);
    expect((await organizer.post(`/events/${id}/staff`, { email: 'nobody@example.com' })).status).toBe(404);
    await organizer.delete(`/events/${id}/staff/${attendee.user.id}`);
    expect((await organizer.get(`/events/${id}/staff`)).body.staff).toEqual([]);
  });

  it('answers 404 for IDs that do not exist or are not IDs', async () => {
    expect((await attendee.get(`/events/${randomUUID()}`)).status).toBe(404);
    expect((await attendee.get("/events/1' OR 1=1")).status).toBe(404);
  });
});

describe('seat rules enforced by the database', () => {
  const setSeat = (id, sql) => api.pool.query(
    `UPDATE seats SET ${sql} WHERE id = (SELECT min(id) FROM seats WHERE event_id = $1)`, [id],
  );

  it('rejects impossible seat states', async () => {
    const { id } = await published();
    for (const sql of [
      "state = 'sold'",
      "state = 'held', order_id = gen_random_uuid()",
      'order_id = gen_random_uuid()',
      "state = 'lost'",
      'state = NULL',
    ]) await expect(setSeat(id, sql), sql).rejects.toThrow(/violates/);
  });

  it('rejects a price tier from another event', async () => {
    const [a, b] = [await published(), await published()];
    await expect(
      setSeat(a.id, `tier_id = (SELECT id FROM price_tiers WHERE event_id = '${b.id}' LIMIT 1)`),
    ).rejects.toThrow(/foreign key/);
  });

  it('shows an expired hold as available with no cleanup job', async () => {
    const { id } = await api.eventOnSale();
    const readFirst = async () => (await attendee.get(`/events/${id}/seats`)).body.seats[0];
    const firstSeat = async () => (await readFirst()).state;
    await attendee.hold(id, [(await readFirst()).id]);
    expect(await firstSeat()).toBe('held');
    await setSeat(id, "hold_expires_at = now() - interval '1 second'");
    expect(await firstSeat()).toBe('available');
  });
});

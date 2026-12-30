import { setTimeout as wait } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { eventInput, seatMapInput, useApi } from './helpers.js';

const MAX_AGE = 300;
const api = useApi({ settings: { seatMapMaxAgeMs: MAX_AGE } });
const stateOf = async (event, i, who = api.browser()) =>
  (await who.get(`/events/${event.id}/seats`)).body.seats[i].state;
/** How often the seats of any event were really read. */
function countReads() {
  const spy = vi.spyOn(api.pool, 'query');
  return () => spy.mock.calls.filter(([text]) => typeof text === 'string' && text.includes('FROM seats WHERE event_id')).length;
}

describe('shared seat map', () => {
  it('reads the seats once for 50 viewers at the same moment', async () => {
    const event = await api.eventOnSale();
    await wait(MAX_AGE + 50);
    const reads = countReads();
    const maps = await Promise.all(Array.from({ length: 50 }, () => api.browser().get(`/events/${event.id}/seats`)));
    expect(maps.every((m) => m.status === 200 && m.body.seats.length === 20)).toBe(true);
    expect(reads()).toBe(1);
  });

  it('is out of date for a moment only, and never decides who gets a seat', async () => {
    const event = await api.eventOnSale();
    const [first, second] = await api.buyers(2);
    expect(await stateOf(event, 0)).toBe('available');
    expect((await first.hold(event.id, [event.seats[0]])).status).toBe(201);
    expect(await stateOf(event, 0)).toBe('available'); // the old picture
    expect((await second.hold(event.id, [event.seats[0]])).status).toBe(409); // the truth
    await wait(MAX_AGE + 50);
    expect(await stateOf(event, 0)).toBe('held');
  });

  it('never shows a draft to anyone but its organizer, before or after they look', async () => {
    const organizer = await api.signUp('organizer');
    const { id } = (await organizer.post('/events', eventInput())).body.event;
    await organizer.put(`/events/${id}/seat-map`, seatMapInput());
    expect((await api.browser().get(`/events/${id}/seats`)).status).toBe(404);
    expect((await organizer.get(`/events/${id}/seats`)).body.seats).toHaveLength(40);
    expect((await api.browser().get(`/events/${id}/seats`)).status).toBe(404);
    // Publishing works at once: "not public" was never remembered.
    await organizer.post(`/events/${id}/publish`);
    expect((await api.browser().get(`/events/${id}/seats`)).status).toBe(200);
  });

  it('does not remember a failure', async () => {
    const event = await api.eventOnSale();
    await wait(MAX_AGE + 50);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(api.pool, 'query').mockRejectedValueOnce(new Error('connection lost'));
    expect((await api.browser().get(`/events/${event.id}/seats`)).status).toBe(500);
    expect((await api.browser().get(`/events/${event.id}/seats`)).status).toBe(200);
  });

  it('sends nothing if the browser has this version, and compresses if it can', async () => {
    const event = await api.eventOnSale();
    const get = (headers) => fetch(`${api.url}/events/${event.id}/seats`, { headers });
    const packed = await get({ 'accept-encoding': 'gzip' });
    const plain = await get({ 'accept-encoding': 'identity' });
    expect(packed.headers.get('content-encoding')).toBe('gzip');
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(await packed.json()).toEqual(await plain.json());
    const same = await get({ 'if-none-match': packed.headers.get('etag'), 'cache-control': 'max-age=0' });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe('');

    const [buyer] = await api.buyers(1);
    await buyer.hold(event.id, [event.seats[0]]);
    await wait(MAX_AGE + 50);
    expect((await get({ 'if-none-match': packed.headers.get('etag'), 'cache-control': 'max-age=0' })).status).toBe(200);
  });
});

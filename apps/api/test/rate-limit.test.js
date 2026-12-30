import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRateLimiter } from '../src/rate-limit.js';
import { uniqueEmail, useApi } from './helpers.js';
import { TEST_REDIS_URL } from './test-database.js';

const api = useApi({
  rateLimits: { loginPerEmail: { limit: 3, windowSeconds: 60 }, holdPerUser: { limit: 2, windowSeconds: 60 } },
});
const rule = { limit: 2, windowSeconds: 60 };

describe('rate limits', () => {
  const redis = createClient({ url: TEST_REDIS_URL });
  beforeAll(() => redis.connect());
  afterAll(() => redis.close());

  it('stops repeated login guesses for one email only', async () => {
    const email = uniqueEmail();
    const guess = (e) => api.browser().post('/auth/login', { email: e, password: 'guess' });
    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await guess(email)).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    expect((await guess(uniqueEmail())).status).toBe(401);
  });

  it('limits how fast one person can book', async () => {
    const event = await api.eventOnSale();
    const [fast, other] = await api.buyers(2);
    const statuses = [];
    for (const seat of event.seats.slice(0, 3)) statuses.push((await fast.hold(event.id, [seat])).status);
    expect(statuses).toEqual([201, 201, 429]);
    expect((await other.hold(event.id, [event.seats[5]])).status).toBe(201);
  });

  it('shares one count between API processes and always sets an expiry', async () => {
    const id = randomUUID();
    const [first, second] = [createRateLimiter(redis), createRateLimiter(redis)];
    await first('test', id, rule);
    await second('test', id, rule);
    await expect(first('test', id, rule)).rejects.toMatchObject({ status: 429 });
    expect(await redis.ttl(`rate:test:${id}`)).toBeGreaterThan(0);
  });

  it('still limits when Redis is down or fails midway', async () => {
    const failing = { isReady: true, multi: () => { throw new Error('connection lost'); } };
    for (const client of [null, { isReady: false }, failing]) {
      const limit = createRateLimiter(client);
      await limit('test', 'a', rule);
      await limit('test', 'a', rule);
      await expect(limit('test', 'a', rule)).rejects.toMatchObject({ status: 429 });
    }
  });
});

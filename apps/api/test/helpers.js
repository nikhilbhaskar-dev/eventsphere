import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { createFakeProvider } from '../src/modules/payments/providers/fake.js';
import { relayOutbox } from '../src/outbox.js';
import { handleBatch } from '../../worker/src/handlers.js';
import { runMaintenance } from '../../worker/src/maintenance.js';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './test-database.js';

export const ORIGIN = 'http://localhost:5173';
const PASSWORD = 'correct horse battery';
const DAY = 24 * 60 * 60 * 1000;
export const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();
export const uniqueEmail = () => `${randomUUID()}@example.com`;

async function admin(sql) {
  const url = new URL(TEST_DATABASE_URL);
  url.pathname = '/postgres';
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  await client.query(sql).finally(() => client.end());
}

/** Keeps messages in memory. The real queue is tested in apps/worker/test/queue.test.js. */
function createMemoryQueue() {
  const queue = {
    waiting: [],
    delayed: [],
    down: false,
    async send(messages) {
      if (queue.down) throw new Error('queue is down');
      for (const m of messages) (m.delaySeconds > 0 ? queue.delayed : queue.waiting).push(m);
      return messages.map((m) => m.id);
    },
  };
  return queue;
}

/** Remembers emails and files instead of sending and storing them. */
function createMemoryOutputs() {
  const files = new Map();
  const emails = [];
  return {
    files,
    emails,
    storage: {
      put: async (key, data) => { files.set(key, data); },
      download: async (key) => (files.has(key) ? { data: files.get(key) } : null),
    },
    mailer: { send: async (message) => { emails.push(message); } },
  };
}

const relaxed = { limit: 10_000, windowSeconds: 60 };

/** Starts a real server on a free port for one test file. */
export function useApi({ rateLimits = {}, redis = null, connections, settings = {}, storage } = {}) {
  const ctx = { provider: createFakeProvider(), queue: createMemoryQueue(), ...createMemoryOutputs() };
  const url = new URL(TEST_DATABASE_URL);
  const name = url.pathname.slice(1).replace(/_test$/, `_${randomBytes(4).toString('hex')}_test`);
  let server;

  beforeAll(async () => {
    await admin(`CREATE DATABASE "${name}" TEMPLATE "${url.pathname.slice(1)}"`);
    url.pathname = `/${name}`;
    const config = loadConfig({
      NODE_ENV: 'test', WEB_ORIGIN: ORIGIN, DATABASE_URL: url.href, REDIS_URL: TEST_REDIS_URL,
      TICKET_SIGNING_SECRET: 'only-for-tests-only-for-tests-only-for-tests',
    });
    const allRelaxed = Object.fromEntries(Object.keys(config.rateLimits).map((name) => [name, relaxed]));
    config.rateLimits = { ...allRelaxed, ...rateLimits };
    config.seatMapMaxAgeMs = 0; // most tests look at the map right after a change
    Object.assign(config, settings);
    ctx.pool = createPool(url.href, { max: connections });
    ctx.config = config;
    const app = createApp({ pool: ctx.pool, redis, config, provider: ctx.provider, storage: storage === undefined ? ctx.storage : storage });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    ctx.url = `http://127.0.0.1:${server.address().port}/api/v1`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    await ctx.pool.end();
    await admin(`DROP DATABASE "${name}" WITH (FORCE)`);
  });

  /** Handles every waiting message once. Failed ones wait for the next call. */
  ctx.work = async ({ delayed = false } = {}) => {
    const failed = [];
    await relayOutbox(ctx.pool, ctx.queue);
    if (delayed) ctx.queue.waiting.push(...ctx.queue.delayed.splice(0));
    while (ctx.queue.waiting.length > 0) {
      const result = await handleBatch(ctx, ctx.queue.waiting.splice(0, 10));
      failed.push(...result.failed);
    }
    ctx.queue.waiting.push(...failed);
    return failed.length;
  };
  ctx.maintain = () => runMaintenance(ctx);

  /** One browser: remembers its cookie. */
  ctx.browser = () => {
    let cookie = '';
    const send = async (method, path, body, headers = {}) => {
      const res = await fetch(ctx.url + path, {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json', cookie, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const setCookie = res.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null, setCookie };
    };
    return {
      send,
      getCookie: () => cookie,
      setCookie: (c) => { cookie = c; },
      get: (path) => send('GET', path),
      post: (path, body = {}) => send('POST', path, body),
      put: (path, body) => send('PUT', path, body),
      patch: (path, body) => send('PATCH', path, body),
      delete: (path) => send('DELETE', path),
      checkout: (orderId, key = randomUUID()) =>
        send('POST', `/orders/${orderId}/checkout`, {}, { 'idempotency-key': key }),
      cancel: (orderId, key = randomUUID()) =>
        send('POST', `/orders/${orderId}/cancel`, {}, { 'idempotency-key': key }),
      hold: (eventId, seatIds, key = randomUUID(), pass = undefined) =>
        send('POST', `/events/${eventId}/holds`, { seatIds }, { 'idempotency-key': key, ...(pass && { 'queue-pass': pass }) }),
    };
  };

  ctx.signUp = async (role = 'attendee') => {
    const browser = ctx.browser();
    const email = uniqueEmail();
    const res = await browser.post('/auth/signup', { name: 'Test', email, password: PASSWORD, role });
    if (res.status !== 201) throw new Error(`Signup failed: ${JSON.stringify(res.body)}`);
    return Object.assign(browser, { user: res.body.user, email, password: PASSWORD });
  };

  /** Adds signed-in buyers directly, because hashing 50 passwords would slow the tests. */
  ctx.buyers = async (count) => {
    const tokens = Array.from({ length: count }, () => randomUUID());
    const { rows } = await ctx.pool.query(
      `INSERT INTO users (email, password_hash, name, role)
       SELECT t || '@example.com', 'unusable', 'Buyer', 'attendee' FROM unnest($1::text[]) t
       RETURNING id, email`,
      [tokens],
    );
    await ctx.pool.query(
      `INSERT INTO sessions (token_hash, user_id, expires_at)
       SELECT h, u, now() + interval '1 hour' FROM unnest($1::bytea[], $2::uuid[]) AS x (h, u)`,
      [rows.map((r) => createHash('sha256').update(r.email.split('@')[0]).digest()), rows.map((r) => r.id)],
    );
    return rows.map((user) => {
      const browser = ctx.browser();
      browser.setCookie(`session=${user.email.split('@')[0]}`);
      return Object.assign(browser, { user });
    });
  };

  /** Delivers a signed webhook, as the provider would. */
  ctx.webhook = async (event) => {
    const { body, headers } = ctx.provider.signWebhook(event);
    return fetch(`${ctx.url}/webhooks/fake`, { method: 'POST', body, headers });
  };

  /** A published event on sale now. Returns its ID and seat IDs in order. */
  ctx.eventOnSale = async ({ rows = 2, seatsPerRow = 10, maxSeatsPerUser = 6, pricePaise = 50000, ...details } = {}) => {
    ctx.organizer ??= await ctx.signUp('organizer');
    const { body } = await ctx.organizer.post('/events', eventInput({ saleStartsAt: inDays(-1), maxSeatsPerUser, ...details }));
    const id = body.event.id;
    await ctx.organizer.put(`/events/${id}/seat-map`, {
      tiers: [{ name: 'All', pricePaise }],
      sections: [{ name: 'Floor', tier: 'All', rows, seatsPerRow }],
    });
    await ctx.organizer.post(`/events/${id}/publish`);
    const map = await ctx.organizer.get(`/events/${id}/seats`);
    return { id, seats: map.body.seats.map((s) => s.id) };
  };
  return ctx;
}

export const eventInput = (over = {}) => ({
  title: 'Test Show', venue: 'Hall', startsAt: inDays(10), saleStartsAt: inDays(1), ...over,
});
export const seatMapInput = () => ({
  tiers: [{ name: 'Gold', pricePaise: 100000 }, { name: 'Silver', pricePaise: 50000 }],
  sections: [
    { name: 'Front', tier: 'Gold', rows: 2, seatsPerRow: 5 },
    { name: 'Back', tier: 'Silver', rows: 3, seatsPerRow: 10 },
  ],
});

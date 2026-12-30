import { createServer } from 'node:http';
import { once } from 'node:events';
import { createClient } from 'redis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { loadSecrets } from '../src/secrets.js';
import { ORIGIN, uniqueEmail, useApi } from './helpers.js';
import { TEST_REDIS_URL } from './test-database.js';

const SECRET = 'a-secret-that-only-vercel-knows-123456';
const redis = createClient({ url: TEST_REDIS_URL });
beforeAll(() => redis.connect());
afterAll(() => redis.close());
const api = useApi({
  settings: { proxySecret: SECRET, trustProxyHops: 1 },
  rateLimits: { loginPerIp: { limit: 2, windowSeconds: 60 } },
  redis,
});

describe('only the website may call the API', () => {
  const get = (path, headers) => fetch(`${api.url}${path}`, { headers });

  it('refuses requests without the secret, or with a wrong one', async () => {
    expect((await get('/events')).status).toBe(403);
    expect((await get('/events', { 'x-origin-secret': `${SECRET}x` })).status).toBe(403);
    expect((await get('/events', { 'x-origin-secret': SECRET })).status).toBe(200);
  });

  it('counts visitors by the address Vercel saw, however many proxies follow', async () => {
    const run = (visitor) => fetch(`${api.url}/auth/login`, {
      method: 'POST',
      headers: {
        origin: ORIGIN, 'content-type': 'application/json', 'x-origin-secret': SECRET,
        'x-vercel-forwarded-for': visitor, 'x-forwarded-for': `${visitor}, 10.0.0.1, 10.0.0.2`,
      },
      body: JSON.stringify({ email: uniqueEmail(), password: 'wrong password 1' }),
    }).then((r) => r.status);
    expect([await run('203.0.113.1'), await run('203.0.113.1'), await run('203.0.113.1')]).toEqual([401, 401, 429]);
    expect(await run('203.0.113.2')).toBe(401);
  });

  it('refuses a direct webhook too, but answers uptime checks', async () => {
    expect((await fetch(`${api.url}/webhooks/fake`, { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await get('/health')).status).toBe(200);
  });
});

describe('production settings', () => {
  const good = {
    NODE_ENV: 'production', WEB_ORIGIN: 'https://site.example', DATABASE_URL: 'postgres://db', PROXY_SECRET: SECRET,
    TICKET_SIGNING_SECRET: 'x'.repeat(32), PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_1',
    RAZORPAY_KEY_SECRET: 's', RAZORPAY_WEBHOOK_SECRET: 's', TICKETS_BUCKET: 'b',
    QUEUE_URL: 'https://sqs.example/1/q', SMTP_URL: 'smtps://mail.example',
  };
  it('starts with all of them, and names a missing one', () => {
    expect(loadConfig(good).proxySecret).toBe(SECRET);
    for (const name of ['PROXY_SECRET', 'TICKETS_BUCKET', 'QUEUE_URL', 'SMTP_URL', 'RAZORPAY_WEBHOOK_SECRET']) {
      expect(() => loadConfig({ ...good, [name]: undefined })).toThrow(name);
    }
  });

  it('needs no AWS or email in one process, but still the secrets', () => {
    const single = { ...good, RUN_MODE: 'single', TICKETS_BUCKET: undefined, QUEUE_URL: undefined, SMTP_URL: undefined };
    expect(loadConfig(single)).toMatchObject({ isSingleProcess: true });
    expect(() => loadConfig({ ...single, PROXY_SECRET: undefined })).toThrow('PROXY_SECRET');
    expect(() => loadConfig({ ...single, PAYMENT_PROVIDER: 'fake' })).toThrow('PAYMENT_PROVIDER');
  });

  it('refuses a badly pasted connection string without printing it', () => {
    const wrong = {
      REDIS_URL: ['redis-cli --tls -u redis://default:hunter2@host:6379', 'https://default:hunter2@host', '"rediss://default:hunter2@host"'],
      DATABASE_URL: ["psql 'postgresql://u:hunter2@host/db'", "'postgresql://u:hunter2@host/db'", 'postgresql://u:hunter2@host/db -x', ''],
    };
    for (const [name, values] of Object.entries(wrong)) {
      for (const value of values) {
        let message;
        try { loadConfig({ ...good, [name]: value }); } catch (err) { ({ message } = err); }
        expect(message).toContain(name);
        expect(message).not.toContain('hunter2');
      }
    }
    expect(loadConfig({ ...good, REDIS_URL: 'rediss://default:x@host:6379', DATABASE_URL: 'postgresql://u:x@host/db?sslmode=require' })).toBeTruthy();
  });

  it('takes pretend payments on a live site only when told twice', () => {
    const noKeys = { RAZORPAY_KEY_ID: undefined, RAZORPAY_KEY_SECRET: undefined, RAZORPAY_WEBHOOK_SECRET: undefined };
    const demo = { ...good, ...noKeys, PAYMENT_PROVIDER: undefined, ALLOW_PRETEND_PAYMENTS: 'true' };
    expect(loadConfig(demo).payments.provider).toBe('fake');
    expect(() => loadConfig({ ...demo, ALLOW_PRETEND_PAYMENTS: undefined })).toThrow('PAYMENT_PROVIDER');
    expect(() => loadConfig({ ...demo, ALLOW_PRETEND_PAYMENTS: 'false' })).toThrow('PAYMENT_PROVIDER');
  });
});

describe('secrets from Parameter Store', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reads every page into the environment', async () => {
    const requests = [];
    const store = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks));
      requests.push(body);
      res.setHeader('content-type', 'application/x-amz-json-1.1');
      res.end(JSON.stringify(body.NextToken
        ? { Parameters: [{ Name: '/app/prod/SMTP_URL', Value: 'two' }] }
        : { Parameters: [{ Name: '/app/prod/DATABASE_URL', Value: 'one' }], NextToken: 'more' }));
    }).listen(0, '127.0.0.1');
    await once(store, 'listening');
    vi.stubEnv('AWS_ENDPOINT_URL', `http://127.0.0.1:${store.address().port}`);
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'fake');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'fake');
    const env = { SECRETS_PATH: '/app/prod', AWS_REGION: 'ap-southeast-1' };
    await loadSecrets(env);
    store.close();
    expect(env).toMatchObject({ DATABASE_URL: 'one', SMTP_URL: 'two' });
    expect(requests).toMatchObject([{ Path: '/app/prod', WithDecryption: true }, { NextToken: 'more' }]);
  });

  it('does nothing on a developer machine', async () => {
    const env = { DATABASE_URL: 'local' };
    await loadSecrets(env);
    expect(env).toEqual({ DATABASE_URL: 'local' });
  });
});

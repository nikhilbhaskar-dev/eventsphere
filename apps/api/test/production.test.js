import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { loadSecrets } from '../src/secrets.js';
import { useApi } from './helpers.js';

const SECRET = 'a-secret-that-only-vercel-knows-123456';
const api = useApi({ settings: { proxySecret: SECRET } });

describe('only the website may call the API', () => {
  const get = (path, headers) => fetch(`${api.url}${path}`, { headers });

  it('refuses requests without the secret, or with a wrong one', async () => {
    expect((await get('/events')).status).toBe(403);
    expect((await get('/events', { 'x-origin-secret': `${SECRET}x` })).status).toBe(403);
    expect((await get('/events', { 'x-origin-secret': SECRET })).status).toBe(200);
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

import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createJobRunner } from '../src/job-runner.js';
import { createRazorpayProvider } from '../src/modules/payments/providers/razorpay.js';

// A stub that answers like Razorpay's documented API. No real request leaves this machine.
const seen = [];
let reply;
let provider;
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  seen.push({ method: req.method, url: req.url, headers: req.headers, body: body && JSON.parse(body) });
  if (reply.hangUp) return req.socket.destroy();
  res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body));
});
beforeAll(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  provider = createRazorpayProvider({
    keyId: 'rzp_test_abc', keySecret: 'stub-key', webhookSecret: 'stub-hook',
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  });
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => { seen.length = 0; reply = {}; });
const hmac = (text, key) => createHmac('sha256', key).update(text).digest('hex');

describe('Razorpay requests', () => {
  it('creates an order that is captured automatically', async () => {
    reply = { body: { id: 'order_1' } };
    expect(await provider.createOrder({ orderId: 'our-id', amountPaise: 50000 })).toBe('order_1');
    expect(seen[0]).toMatchObject({
      method: 'POST', url: '/orders',
      headers: { authorization: `Basic ${Buffer.from('rzp_test_abc:stub-key').toString('base64')}` },
      body: { amount: 50000, currency: 'INR', receipt: 'our-id', payment: { capture: 'automatic' } },
    });
  });

  it('sends the same refund body and key on every try', async () => {
    reply = { body: { id: 'rfnd_1', status: 'pending', notes: { refundKey: 'abc-123-1' } } };
    const args = { refundKey: 'abc-123-1', paymentId: 'pay_1', amountPaise: 50000 };
    expect(await provider.createRefund(args)).toEqual({ providerRefundId: 'rfnd_1', refundKey: 'abc-123-1', status: 'submitted' });
    await provider.createRefund(args);
    expect(seen[0].url).toBe('/payments/pay_1/refund');
    expect(seen[0].headers['x-refund-idempotency']).toBe('abc-123-1');
    expect(seen[1].body).toEqual(seen[0].body);
  });

  it('counts only captured payments as money', async () => {
    const item = (status) => ({ id: `pay_${status}`, order_id: 'order_1', amount: 1, currency: 'INR', status, captured: true });
    reply = { body: { entity: 'collection', items: ['created', 'authorized', 'captured', 'refunded', 'failed'].map(item) } };
    const captured = (await provider.listPayments('order_1')).filter((p) => p.captured);
    expect(captured.map((p) => p.paymentId)).toEqual(['pay_captured']);
  });

  it('knows which failures are worth retrying, and never puts keys in messages', async () => {
    const failure = async (r) => { reply = r; return provider.fetchPayment('pay_1').catch((e) => e); };
    for (const status of [401, 409, 429, 500, 503]) {
      expect((await failure({ status, body: {} })).retryable, String(status)).toBe(true);
    }
    expect((await failure({ hangUp: true })).retryable).toBe(true);
    const rejected = await failure({ status: 400, body: { error: { description: 'Already refunded' } } });
    expect(rejected).toMatchObject({ retryable: false, message: 'Razorpay said 400: Already refunded' });
  });

  it('cannot be tricked into calling another address by a strange payment ID', async () => {
    reply = { body: { id: 'x', status: 'failed' } };
    await provider.fetchPayment('../refunds?x=1');
    expect(seen[0].url).toBe('/payments/..%2Frefunds%3Fx%3D1');
  });
});

describe('Razorpay signatures and events', () => {
  it('checks the browser\'s signature as documented', () => {
    const claim = { providerOrderId: 'order_1', paymentId: 'pay_1', signature: hmac('order_1|pay_1', 'stub-key') };
    expect(provider.isValidCheckout(claim)).toBe(true);
    expect(provider.isValidCheckout({ ...claim, paymentId: 'pay_2' })).toBe(false);
    expect(provider.isValidCheckout({ ...claim, signature: undefined })).toBe(false);
  });

  it('checks webhooks on the exact bytes, with the webhook secret', () => {
    const raw = Buffer.from('{ "event": "payment.captured",  "payload": {} }'); // odd spacing on purpose
    const headers = { 'x-razorpay-signature': hmac(raw, 'stub-hook'), 'x-razorpay-event-id': 'evt_1' };
    expect(provider.readWebhook(raw, headers)).toMatchObject({ eventId: 'evt_1', type: 'payment.captured' });
    expect(() => provider.readWebhook(Buffer.from(raw.toString().replace('  ', ' ')), headers)).toThrow();
    expect(() => provider.readWebhook(raw, { ...headers, 'x-razorpay-signature': hmac(raw, 'stub-key') })).toThrow();
  });

  it('reads payment and refund events, and ignores the rest', () => {
    const payment = { entity: { id: 'pay_1', order_id: 'order_1', amount: 50000, currency: 'INR', status: 'captured' } };
    expect(provider.parseEvent({ event: 'payment.captured', payload: { payment } }).payment)
      .toEqual({ paymentId: 'pay_1', providerOrderId: 'order_1', amountPaise: 50000, currency: 'INR', captured: true });
    const refund = { entity: { id: 'rfnd_1', payment_id: 'pay_1', status: 'processed', notes: [] } };
    expect(provider.parseEvent({ event: 'refund.failed', payload: { refund, payment } }))
      .toEqual({ refund: { providerRefundId: 'rfnd_1', refundKey: null, status: 'failed' } });
    expect(provider.parseEvent({ event: 'payment.authorized', payload: { payment } })).toEqual({});
  });
});

describe('payment settings', () => {
  const env = {
    WEB_ORIGIN: 'http://x.test', DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x', TICKET_SIGNING_SECRET: 'x'.repeat(32),
    TICKETS_BUCKET: 'x', QUEUE_URL: 'https://sqs.example.test/1/x', SMTP_URL: 'smtp://mail.example.test',
    PROXY_SECRET: 'x'.repeat(32),
  };
  const razorpay = { PAYMENT_PROVIDER: 'razorpay', RAZORPAY_KEY_ID: 'rzp_test_1', RAZORPAY_KEY_SECRET: 'a', RAZORPAY_WEBHOOK_SECRET: 'b' };
  it('refuses live keys, missing keys, and pretend payments in production', () => {
    expect(loadConfig({ ...env, ...razorpay, NODE_ENV: 'production' }).payments.provider).toBe('razorpay');
    expect(() => loadConfig({ ...env, ...razorpay, RAZORPAY_KEY_ID: 'rzp_live_1' })).toThrow(/RAZORPAY_KEY_ID/);
    expect(() => loadConfig({ ...env, ...razorpay, RAZORPAY_WEBHOOK_SECRET: '' })).toThrow(/RAZORPAY_WEBHOOK_SECRET/);
    expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow(/PAYMENT_PROVIDER/);
    expect(loadConfig({ ...env, RAZORPAY_KEY_ID: '' }).payments.provider).toBe('fake');
  });

  it('refuses a short ticket secret, and local services in production', () => {
    expect(() => loadConfig({ ...env, TICKET_SIGNING_SECRET: 'short' })).toThrow(/TICKET_SIGNING_SECRET/);
    const production = { ...env, ...razorpay, NODE_ENV: 'production' };
    for (const name of ['TICKETS_BUCKET', 'QUEUE_URL', 'SMTP_URL']) {
      expect(() => loadConfig({ ...production, [name]: undefined }), name).toThrow(name);
    }
    expect(loadConfig(production).queue.endpoint).toBeUndefined(); // the real SQS address
  });
});

describe('job runner', () => {
  it('checks often after activity, rests when idle, and never overlaps itself', async () => {
    vi.useFakeTimers();
    let active = 0;
    let most = 0;
    const job = vi.fn(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return 0;
    });
    const runner = createJobRunner(job);
    runner.wake();
    await vi.advanceTimersByTimeAsync(5);
    runner.wake(); // while running
    runner.wake();
    await vi.advanceTimersByTimeAsync(100);
    expect(job).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    const afterBusy = job.mock.calls.length;
    expect(afterBusy).toBeGreaterThan(10);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(job.mock.calls.length - afterBusy).toBeLessThanOrEqual(2);
    expect(most).toBe(1);
    const stopping = runner.stop();
    await vi.advanceTimersByTimeAsync(20);
    await stopping;
    const total = job.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(job).toHaveBeenCalledTimes(total);
    vi.useRealTimers();
  });
});

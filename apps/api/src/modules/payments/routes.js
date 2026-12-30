import { idSchema, verifyPaymentSchema } from '@eventsphere/shared';
import { Router } from 'express';
import { z } from 'zod';
import { ApiError } from '../../errors.js';
import { runIdempotent } from '../../idempotency.js';
import { enqueue, TOPICS } from '../../outbox.js';
import { requireUser } from '../../middleware/auth.js';
import { parse, parseId } from '../../validate.js';
import { getOrder } from '../booking/service.js';
import { InvalidSignature } from './providers/interface.js';
import { cancelOrder, prepareCheckout, saveCheckout, verifyPayment } from './service.js';
import { processWebhook, saveWebhook } from './webhooks.js';

export function paymentRoutes({ pool, config, provider, limit, wakeRelay }) {
  const router = Router();
  const limitUser = (req) => limit('payment:user', req.user.id, config.rateLimits.paymentPerUser);

  router.post('/orders/:id/checkout', requireUser(), async (req, res) => {
    await limitUser(req);
    const orderId = parseId(req.params.id, 'Order');
    const userId = req.user.id;
    const providerOrderId = await prepareCheckout(pool, provider, orderId, userId);
    const { status, body } = await runIdempotent(pool, req, null, async (tx) => ({
      status: 200,
      body: { checkout: await saveCheckout(tx, provider, { orderId, userId, providerOrderId }) },
    }));
    wakeRelay();
    res.status(status).json(body);
  });

  // Needs no idempotency key: the payment ID already identifies it.
  router.post('/orders/:id/verify-payment', requireUser(), async (req, res) => {
    await limitUser(req);
    const orderId = parseId(req.params.id, 'Order');
    const input = parse(verifyPaymentSchema, req.body);
    const result = await verifyPayment(pool, provider, { orderId, userId: req.user.id, ...input });
    wakeRelay();
    // 202: we believe you, but the provider has not confirmed the money yet.
    res.status(result === 'not_captured' ? 202 : 200).json({ order: await getOrder(pool, orderId, req.user.id) });
  });

  router.post('/orders/:id/cancel', requireUser(), async (req, res) => {
    await limitUser(req);
    const orderId = parseId(req.params.id, 'Order');
    const { status, body } = await runIdempotent(pool, req, null, async (tx) => {
      await cancelOrder(tx, { orderId, userId: req.user.id });
      return { status: 200, body: { order: await getOrder(tx, orderId, req.user.id) } };
    });
    wakeRelay();
    res.status(status).json(body);
  });

  // The pretend payment window. A live site has it only if ALLOW_PRETEND_PAYMENTS says so.
  if (provider.name === 'fake') {
    router.post('/fake-payments', requireUser(), async (req, res) => {
      const { orderId } = parse(z.strictObject({ orderId: idSchema }), req.body);
      const { rows } = await pool.query(
        'SELECT provider_order_id, total_paise FROM orders WHERE id = $1 AND user_id = $2 AND provider_order_id IS NOT NULL',
        [orderId, req.user.id],
      );
      if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Start the checkout first');
      res.json(provider.pay({ providerOrderId: rows[0].provider_order_id, amountPaise: rows[0].total_paise }));
    });
  }
  return router;
}

/**
 * Check the signature, save the event, then act on it. Once it is saved we answer
 * 200 even if acting on it failed, because our own worker retries saved events.
 */
export function webhookRoute({ pool, provider, wakeRelay }) {
  return async (req, res) => {
    let event;
    try {
      event = provider.readWebhook(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.headers);
    } catch (err) {
      if (err instanceof InvalidSignature) throw new ApiError(400, 'BAD_SIGNATURE', 'The signature is not valid');
      if (err instanceof SyntaxError) throw new ApiError(400, 'INVALID_JSON', 'The request is not valid JSON');
      throw err;
    }
    const saved = await saveWebhook(pool, provider.name, event);
    if (!saved.done) {
      try {
        await processWebhook(pool, provider, saved.id);
      } catch (err) {
        console.error(`Webhook ${saved.id} will be retried:`, err.message);
        await enqueue(pool, TOPICS.WEBHOOK_RETRY, [{ webhookId: saved.id }], { delaySeconds: 60 });
      }
    }
    wakeRelay();
    res.json({ received: true });
  };
}

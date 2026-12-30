import { holdSchema } from '@eventsphere/shared';
import { Router } from 'express';
import { runIdempotent } from '../../idempotency.js';
import { requireUser } from '../../middleware/auth.js';
import { parse, parseId } from '../../validate.js';
import { giveUpTurn, requirePass } from '../waiting-room/service.js';
import { getOrder, holdSeats, listOrders, rejectTakenSeats, releaseOrder } from './service.js';

export function bookingRoutes({ pool, redis, config, limit }) {
  const router = Router();

  router.post('/events/:id/holds', requireUser(), async (req, res) => {
    await limit('hold:ip', req.ip, config.rateLimits.holdPerIp);
    await limit('hold:user', req.user.id, config.rateLimits.holdPerUser);
    const { seatIds } = parse(holdSchema, req.body);
    const request = { userId: req.user.id, eventId: parseId(req.params.id, 'Event'), seatIds };

    await requirePass({ pool, config }, { ...request, pass: req.get('queue-pass') });
    await rejectTakenSeats(pool, request);
    const { status, body, replayed } = await runIdempotent(pool, req, seatIds, async (tx) => ({
      status: 201,
      body: { order: await holdSeats(tx, request) },
    }));
    giveUpTurn(redis, request);
    if (replayed) res.set('Idempotent-Replayed', 'true');
    res.status(status).json(body);
  });

  router.get('/orders', requireUser(), async (req, res) => {
    res.json({ orders: await listOrders(pool, req.user.id) });
  });

  router.get('/orders/:id', requireUser(), async (req, res) => {
    res.json({ order: await getOrder(pool, parseId(req.params.id, 'Order'), req.user.id) });
  });

  router.post('/orders/:id/release', requireUser(), async (req, res) => {
    const orderId = parseId(req.params.id, 'Order');
    await releaseOrder(pool, orderId, req.user.id);
    res.json({ order: await getOrder(pool, orderId, req.user.id) });
  });

  return router;
}

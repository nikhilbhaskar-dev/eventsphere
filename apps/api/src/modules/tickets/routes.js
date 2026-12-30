import { checkInSchema } from '@eventsphere/shared';
import { Router } from 'express';
import { requireUser } from '../../middleware/auth.js';
import { parse, parseId } from '../../validate.js';
import { checkIn, downloadTickets, listGateEvents, listTickets } from './service.js';

export function ticketRoutes({ pool, config, storage, limit }) {
  const router = Router();
  const secret = config.ticketSecret;

  router.get('/orders/:id/tickets', requireUser(), async (req, res) => {
    const orderId = parseId(req.params.id, 'Order');
    res.json({ tickets: await listTickets(pool, { orderId, userId: req.user.id, secret }) });
  });

  router.get('/orders/:id/tickets.pdf', requireUser(), async (req, res) => {
    await limit('pdf:user', req.user.id, config.rateLimits.pdfPerUser); // making a PDF is slow work
    const orderId = parseId(req.params.id, 'Order');
    const file = await downloadTickets(pool, storage, { orderId, userId: req.user.id, secret });
    res.set('Cache-Control', 'private, no-store');
    if (file.url) return res.redirect(303, file.url);
    res.attachment('eventsphere-tickets.pdf').type('application/pdf').send(file.data);
  });

  router.get('/gate/events', requireUser(), async (req, res) => {
    res.json({ events: await listGateEvents(pool, req.user.id) });
  });

  router.post('/events/:id/check-ins', requireUser(), async (req, res) => {
    const eventId = parseId(req.params.id, 'Event');
    const { code } = parse(checkInSchema, req.body);
    res.json({ ticket: await checkIn(pool, { eventId, userId: req.user.id, code, secret }) });
  });

  return router;
}

import { addStaffSchema, createEventSchema, ROLES, seatMapSchema, updateEventSchema } from '@eventsphere/shared';
import { Router } from 'express';
import { requireUser } from '../../middleware/auth.js';
import { parse, parseId } from '../../validate.js';
import { getDashboard } from './dashboard.js';
import { createSeatMapCache } from './seat-map-cache.js';
import * as events from './service.js';

export function eventRoutes({ pool, redis, config, wakeRelay }) {
  const router = Router();
  const getPublicSeatMap = createSeatMapCache(pool, config.seatMapMaxAgeMs);
  const organizerOnly = requireUser(ROLES.ORGANIZER);
  const eventId = (req) => parseId(req.params.id, 'Event');

  router.get('/', async (_req, res) => {
    res.json({ events: await events.listPublishedEvents(pool) });
  });

  // Must come before /:id, or "mine" would be read as an ID.
  router.get('/mine', organizerOnly, async (req, res) => {
    res.json({ events: await events.listOrganizerEvents(pool, req.user.id) });
  });

  router.get('/:id', async (req, res) => {
    res.json({ event: await events.getVisibleEvent(pool, eventId(req), req.user?.id) });
  });

  router.get('/:id/seats', async (req, res) => {
    const id = eventId(req);
    const map = await getPublicSeatMap(id);
    if (!map) {
      // A draft, for its organizer only. Anything else is a 404.
      const event = await events.getVisibleEvent(pool, id, req.user?.id);
      return res.json(await events.getSeatMap(pool, event.id));
    }
    // Express answers 304 with no body if the browser already has this version.
    res.set('ETag', map.etag).vary('Accept-Encoding').type('json');
    if (!req.acceptsEncodings('gzip')) return res.send(map.plain);
    res.set('Content-Encoding', 'gzip').send(map.gzipped);
  });

  router.post('/', organizerOnly, async (req, res) => {
    const input = parse(createEventSchema, req.body);
    res.status(201).json({ event: await events.createEvent(pool, req.user.id, input) });
  });

  router.patch('/:id', organizerOnly, async (req, res) => {
    const changes = parse(updateEventSchema, req.body);
    res.json({ event: await events.updateEvent(pool, eventId(req), req.user.id, changes) });
  });

  router.put('/:id/seat-map', organizerOnly, async (req, res) => {
    const map = parse(seatMapSchema, req.body);
    res.json(await events.replaceSeatMap(pool, eventId(req), req.user.id, map));
  });

  router.post('/:id/publish', organizerOnly, async (req, res) => {
    res.json({ event: await events.publishEvent(pool, eventId(req), req.user.id) });
  });

  router.post('/:id/cancel', organizerOnly, async (req, res) => {
    const event = await events.cancelEvent(pool, eventId(req), req.user.id);
    wakeRelay(); // sends the refunds
    res.json({ event });
  });

  router.get('/:id/dashboard', organizerOnly, async (req, res) => {
    res.json(await getDashboard({ pool, redis }, eventId(req), req.user.id));
  });

  router.get('/:id/staff', organizerOnly, async (req, res) => {
    const event = await events.getOwnedEvent(pool, eventId(req), req.user.id);
    res.json({ staff: await events.listStaff(pool, event.id) });
  });

  router.post('/:id/staff', organizerOnly, async (req, res) => {
    const { email } = parse(addStaffSchema, req.body);
    const event = await events.getOwnedEvent(pool, eventId(req), req.user.id);
    res.status(201).json({ member: await events.addStaff(pool, event.id, email) });
  });

  router.delete('/:id/staff/:userId', organizerOnly, async (req, res) => {
    const event = await events.getOwnedEvent(pool, eventId(req), req.user.id);
    await events.removeStaff(pool, event.id, parseId(req.params.userId, 'Staff member'));
    res.status(204).end();
  });

  return router;
}

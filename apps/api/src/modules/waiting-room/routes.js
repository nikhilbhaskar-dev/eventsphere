import { Router } from 'express';
import { requireUser } from '../../middleware/auth.js';
import { parseId } from '../../validate.js';
import { visitWaitingRoom } from './service.js';

export function waitingRoomRoutes(deps) {
  const router = Router();
  // One route for joining and for asking, because both are the same safe action.
  router.post('/events/:id/queue', requireUser(), async (req, res) => {
    await deps.limit('queue:user', req.user.id, deps.config.rateLimits.queuePerUser);
    res.json(await visitWaitingRoom(deps, { eventId: parseId(req.params.id, 'Event'), userId: req.user.id }));
  });
  return router;
}

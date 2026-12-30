import { Router } from 'express';
import { parseId } from '../../validate.js';
import { findRunningRun, getRun, startRun } from './service.js';

/** Open to visitors without an account. The request chooses nothing, so it cannot ask for a bigger run. */
export function demoRoutes(deps) {
  const { pool, config, limit } = deps;
  const router = Router();

  router.post('/demo/runs', async (req, res) => {
    const running = await findRunningRun(pool);
    if (running) return res.json({ id: running, joined: true });
    await limit('demo:ip', req.ip, config.rateLimits.demoPerIp);
    await limit('demo:all', 'everyone', config.rateLimits.demoPerDay);
    const { id } = await startRun(deps);
    res.status(202).json({ id, joined: false });
  });

  router.get('/demo/runs/:id', async (req, res) => {
    res.json(await getRun(pool, parseId(req.params.id, 'Run')));
  });
  return router;
}

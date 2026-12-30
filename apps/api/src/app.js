import express from 'express';
import { notFound } from './errors.js';
import { loadUser } from './middleware/auth.js';
import { handleErrors } from './middleware/errors.js';
import { requireOwnOrigin } from './middleware/origin.js';
import { authRoutes } from './modules/auth/routes.js';
import { requireProxy } from './middleware/proxy.js';
import { bookingRoutes } from './modules/booking/routes.js';
import { demoRoutes } from './modules/demo/routes.js';
import { eventRoutes } from './modules/events/routes.js';
import { paymentRoutes, webhookRoute } from './modules/payments/routes.js';
import { ticketRoutes } from './modules/tickets/routes.js';
import { waitingRoomRoutes } from './modules/waiting-room/routes.js';
import { createRateLimiter } from './rate-limit.js';

/**
 * Builds the app without starting it, so tests can supply their own database.
 * wakeRelay asks for outbox messages to be sent now. Without it they are only sent later.
 */
export function createApp({ pool, redis, config, provider, storage, wakeRelay = () => {} }) {
  const app = express();
  const deps = { pool, redis, config, provider, storage, wakeRelay, limit: createRateLimiter(redis) };

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);

  // Does not touch the database, so uptime checks do not keep Neon awake.
  app.get('/api/v1/health', (_req, res) => res.json({ status: 'ok' }));

  app.use(requireProxy(config.proxySecret));

  // Before the origin check and JSON parsing: Razorpay is not our website, and
  // its signature covers the exact bytes it sent.
  app.post(`/api/v1/webhooks/${provider.name}`, express.raw({ type: () => true, limit: '1mb' }), webhookRoute(deps));

  app.use(requireOwnOrigin(config.webOrigin));
  app.use(express.json({ limit: '100kb' }));
  app.use((_req, res, next) => {
    // Answers can depend on who is signed in, so shared caches must not keep them.
    res.set('Cache-Control', 'private, no-cache');
    next();
  });
  app.use(loadUser(deps));

  app.use('/api/v1/auth', authRoutes(deps));
  app.use('/api/v1/events', eventRoutes(deps));
  app.use('/api/v1', bookingRoutes(deps));
  app.use('/api/v1', paymentRoutes(deps));
  app.use('/api/v1', ticketRoutes(deps));
  app.use('/api/v1', waitingRoomRoutes(deps));
  app.use('/api/v1', demoRoutes(deps));

  app.use(() => {
    throw notFound();
  });
  app.use(handleErrors);
  return app;
}

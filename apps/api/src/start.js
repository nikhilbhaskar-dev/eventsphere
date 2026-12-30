import { createApp } from './app.js';
import { connectRedis } from './redis.js';

/**
 * Starts the web server.
 * @param {{ config: object, pool: object, provider: object, storage: object | null, wakeRelay: () => void }} deps
 * @returns {{ stop: () => Promise<void> }} stop finishes current requests first, so a restart never cuts one off
 */
export function startApi(deps) {
  const { config, provider } = deps;
  // Optional for the worker. Without it the API would run with weaker rate limits.
  if (!config.redisUrl) throw new Error('Missing or invalid settings: REDIS_URL. See .env.example');
  const redis = connectRedis(config.redisUrl);
  const server = createApp({ ...deps, redis }).listen(config.port, (err) => {
    if (err) throw err;
    console.log(`API listening on http://localhost:${config.port}, payments: ${provider.name}`);
  });
  return {
    async stop() {
      await new Promise((resolve) => { server.close(resolve); });
      redis.destroy();
    },
  };
}

/** Runs stop once when the system asks this program to end. */
export function onShutdown(stop) {
  let stopping;
  const run = () => { stopping ??= stop().then(() => process.exit(0)); };
  process.once('SIGTERM', run);
  process.once('SIGINT', run);
}

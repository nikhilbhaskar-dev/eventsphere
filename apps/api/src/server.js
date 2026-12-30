import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createJobRunner } from './job-runner.js';
import { createProvider } from './modules/payments/providers/index.js';
import { relayOutbox } from './outbox.js';
import { createQueue } from './queue.js';
import { connectRedis } from './redis.js';
import { loadSecrets } from './secrets.js';
import { createStorage } from './storage.js';

await loadSecrets();
const config = loadConfig();
// Optional for the worker. Without it the API would run with weaker rate limits.
if (!config.redisUrl) throw new Error('Missing or invalid settings: REDIS_URL. See .env.example');
const pool = createPool(config.databaseUrl);
const redis = connectRedis(config.redisUrl);

const provider = createProvider(config);
const queue = createQueue(config.queue);
const relay = createJobRunner(() => relayOutbox(pool, queue));
relay.wake(); // send anything a restart interrupted

const server = createApp({ pool, redis, config, provider, storage: createStorage(config), wakeRelay: relay.wake }).listen(config.port, (err) => {
  if (err) throw err;
  console.log(`API listening on http://localhost:${config.port}, payments: ${provider.name}`);
});

/** Finish current requests before exiting, so a restart never cuts one off. */
function shutDown() {
  server.close(async () => {
    await relay.stop();
    queue.close();
    redis.destroy();
    await pool.end();
    process.exit(0);
  });
}
process.once('SIGTERM', shutDown);
process.once('SIGINT', shutDown);

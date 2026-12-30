import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { createJobRunner } from './job-runner.js';
import { createProvider } from './modules/payments/providers/index.js';
import { relayOutbox } from './outbox.js';
import { createQueue } from './queue.js';
import { loadSecrets } from './secrets.js';
import { onShutdown, startApi } from './start.js';
import { createStorage } from './storage.js';

await loadSecrets();
const config = loadConfig();
const pool = createPool(config.databaseUrl);
const queue = createQueue(config.queue);
const relay = createJobRunner(() => relayOutbox(pool, queue));
const api = startApi({ config, pool, provider: createProvider(config), storage: createStorage(config), wakeRelay: relay.wake });
relay.wake(); // send anything a restart interrupted

onShutdown(async () => {
  await api.stop();
  await relay.stop();
  queue.close();
  await pool.end();
});

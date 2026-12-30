import { createPool, createProvider, loadConfig } from '@eventsphere/api';
import { createMailer, createQueue, createStorage } from '@eventsphere/api/aws';

/** Everything the handlers need, built from environment settings. */
export function createDeps(env = process.env) {
  const config = loadConfig(env);
  return {
    config,
    // Each Lambda instance has its own pool, so it stays small.
    pool: createPool(config.databaseUrl, { max: 5 }),
    provider: createProvider(config),
    storage: createStorage(config),
    queue: createQueue(config.queue),
    mailer: createMailer(config.email),
  };
}

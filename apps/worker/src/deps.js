import { createMailer, createPool, createProvider, createQueue, createStorage, loadConfig } from '@eventsphere/api';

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

import { createClient } from 'redis';

/** Connects in the background. The API starts and works without Redis. */
export function connectRedis(url) {
  const client = createClient({ url, disableOfflineQueue: true, commandOptions: { timeout: 500 } });
  let down = false;
  client.on('error', (err) => {
    if (!down) console.warn('Redis is unavailable, using memory for rate limits:', err.code ?? err.message);
    down = true;
  });
  client.on('ready', () => {
    down = false;
  });
  client.connect().catch(() => {});
  return client;
}

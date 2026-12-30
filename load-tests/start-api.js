// The normal API, on its own port and database. Two differences: limits per person
// and per IP are raised, because one machine plays every buyer, and it reports how
// busy it is to run.js.
import { performance } from 'node:perf_hooks';
import { createApp } from '../apps/api/src/app.js';
import { loadConfig } from '../apps/api/src/config.js';
import { createPool } from '../apps/api/src/db.js';
import { createProvider } from '../apps/api/src/modules/payments/providers/index.js';
import { connectRedis } from '../apps/api/src/redis.js';
import { createStorage } from '../apps/api/src/storage.js';

const config = loadConfig();
for (const rule of Object.values(config.rateLimits)) rule.limit = 1e9; // still counted in Redis
const pool = createPool(config.databaseUrl);
const app = createApp({
  pool, redis: connectRedis(config.redisUrl), config, provider: createProvider(config), storage: createStorage(config),
});
app.listen(config.port, () => process.send('ready'));

let cpu;
let loop;
let maxWaiting = 0;
setInterval(() => { maxWaiting = Math.max(maxWaiting, pool.waitingCount); }, 20).unref();
process.on('message', (message) => {
  if (message === 'start') {
    cpu = { ...process.cpuUsage(), at: performance.now() };
    loop = performance.eventLoopUtilization();
    maxWaiting = 0;
  } else if (message === 'stop') {
    const used = process.cpuUsage(cpu);
    process.send({
      cpuPercent: Math.round((used.user + used.system) / 10 / (performance.now() - cpu.at)),
      eventLoopPercent: Math.round(performance.eventLoopUtilization(loop).utilization * 100),
      waitingForConnection: maxWaiting,
    });
  } else process.exit(0);
});

// Runs the worker on this machine, without Lambda.
import { startConsumer } from './consumer.js';
import { createDeps } from './deps.js';
import { runMaintenance } from './maintenance.js';

const MAINTENANCE_MS = 5 * 60_000;

const deps = createDeps();
const consumer = startConsumer(deps);
const maintain = () => runMaintenance(deps).catch((err) => console.error('Maintenance failed:', err.message));
maintain();
const timer = setInterval(maintain, MAINTENANCE_MS);
console.log(`Worker started, payments: ${deps.provider.name}`);

async function shutDown() {
  clearInterval(timer);
  await consumer.stop();
  deps.queue.close();
  deps.mailer.close();
  await deps.pool.end();
  process.exit(0);
}
process.once('SIGTERM', shutDown);
process.once('SIGINT', shutDown);

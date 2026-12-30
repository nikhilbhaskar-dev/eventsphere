// The API and the worker in one process, for hosting that offers only one free
// service. Jobs wait in Postgres, so a restart or a sleeping server loses nothing.
import { createJobRunner, createPool, createPostgresQueue, createProvider, loadConfig, onShutdown, startApi } from '@eventsphere/api';
import { runMaintenance } from './maintenance.js';
import { workThroughJobs } from './work.js';

const MAINTENANCE_MS = 5 * 60_000;

const config = loadConfig();
if (!config.isSingleProcess) throw new Error('Set RUN_MODE=single to run everything in one process');
const pool = createPool(config.databaseUrl);
const deps = {
  config,
  pool,
  provider: createProvider(config),
  queue: createPostgresQueue(pool),
  storage: null, // PDFs are made when someone downloads one
  mailer: null, // free hosts block the ports that email uses
};
const jobs = createJobRunner(() => workThroughJobs(deps));
const maintain = createJobRunner(() => runMaintenance(deps), { busyMs: MAINTENANCE_MS, idleMs: MAINTENANCE_MS });
const api = startApi({ ...deps, wakeRelay: jobs.wake });
jobs.wake();
maintain.wake();

onShutdown(async () => {
  await api.stop();
  await Promise.all([jobs.stop(), maintain.stop()]);
  await pool.end();
});

// Usage: node load-tests/run.js <name> [scenario,scenario] [repeats]
// Starts its own API, runs each scenario several times, and saves results/<name>.json
import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { cpus, loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { createClient } from 'redis';
import { runMigrations } from '../apps/api/scripts/run-migrations.js';
import { createPool } from '../apps/api/src/db.js';
import { createEvent, publishEvent, replaceSeatMap } from '../apps/api/src/modules/events/service.js';

const [name = 'local', only = 'map,line,book,fight', repeats = '3'] = process.argv.slice(2);
const SEATS = { map: 1000, line: 1000, book: 5000, fight: 1000, sale: 1000 };
const BUYERS = 5000;
const PORT = 4200;
const K6 = 'grafana/k6:1.4.0';
const DAY = 24 * 60 * 60 * 1000;
const base = 'postgres://eventsphere:local_only@localhost:5434';
const databaseUrl = `${base}/eventsphere_load`;
const redisUrl = 'redis://localhost:6380/2'; // number 2 is only for load tests
const here = fileURLToPath(new URL('.', import.meta.url));
const run = promisify(execFile);

const admin = new pg.Client({ connectionString: `${base}/eventsphere` });
await admin.connect();
await admin.query('DROP DATABASE IF EXISTS eventsphere_load WITH (FORCE)');
await admin.query('CREATE DATABASE eventsphere_load');
await admin.end();
const redis = await createClient({ url: redisUrl }).connect();
await redis.flushDb();
await runMigrations(databaseUrl, 'up', { log: () => {} });

const pool = createPool(databaseUrl, { max: 2 });
await pool.query(
  `WITH u AS (
     INSERT INTO users (email, password_hash, name, role)
     SELECT 'load-' || n || '@example.com', '', 'Load', 'attendee' FROM generate_series(0, $1 - 1) n RETURNING id, email)
   INSERT INTO sessions (token_hash, user_id, expires_at)
   SELECT sha256(convert_to(split_part(email, '@', 1), 'UTF8')), id, now() + interval '1 day' FROM u`,
  [BUYERS],
);
const organizer = (await pool.query(
  "INSERT INTO users (email, password_hash, name, role) VALUES ('o@example.com', '', 'O', 'organizer') RETURNING id",
)).rows[0].id;

async function createLoadEvent(scenario) {
  const { id } = await createEvent(pool, organizer, {
    title: 'Load', description: '', venue: 'Load', maxSeatsPerUser: 20, waitingRoomEnabled: scenario === 'line',
    startsAt: new Date(Date.now() + 30 * DAY), saleStartsAt: new Date(Date.now() - DAY),
  });
  await replaceSeatMap(pool, id, organizer, {
    tiers: [{ name: 'A', pricePaise: 100000 }, { name: 'B', pricePaise: 50000 }],
    sections: Array.from({ length: SEATS[scenario] / 500 }, (_, i) => ({ name: `S${i}`, tier: i % 2 ? 'B' : 'A', rows: 10, seatsPerRow: 50 })),
  });
  await publishEvent(pool, id, organizer);
  const { rows } = await pool.query('SELECT min(id) AS first FROM seats WHERE event_id = $1', [id]);
  await pool.query('ANALYZE');
  return { id, firstSeat: rows[0].first };
}

const api = fork(`${here}start-api.js`, {
  execArgv: process.env.PROFILE ? ['--cpu-prof', `--cpu-prof-dir=${process.env.PROFILE}`] : [],
  env: {
    ...process.env, NODE_ENV: 'development', PORT, WEB_ORIGIN: 'http://load.test', DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl, PAYMENT_PROVIDER: 'fake', TICKET_SIGNING_SECRET: 'only-for-load-tests-only-for-load-tests',
  },
});
await once(api, 'message');

async function measure(scenario, id, duration) {
  const event = await createLoadEvent(scenario);
  const env = {
    SCENARIO: scenario, API: `http://host.docker.internal:${PORT}/api/v1`, EVENT: event.id, FIRST_SEAT: event.firstSeat,
    SEATS: SEATS[scenario], BUYERS, RUN: id, ...(duration && { DURATION: duration }),
  };
  api.send('start');
  const { stdout } = await run('docker', [
    'run', '--rm', '-v', `${here}k6.js:/k6.js:ro`, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
    K6, 'run', '--quiet', '--no-usage-report', '/k6.js',
  ]);
  api.send('stop');
  const [server] = await once(api, 'message');
  const result = { ...JSON.parse(stdout), ...server };
  // However fast it is, it must still be correct.
  const { rows } = await pool.query(
    `SELECT count(*)::int AS held, count(DISTINCT os.seat_id)::int AS seats FROM order_seats os
     JOIN orders o ON o.id = os.order_id WHERE o.event_id = $1`, [event.id]);
  if (rows[0].held !== rows[0].seats || rows[0].held !== result.won) throw new Error(`Wrong bookings: ${JSON.stringify({ ...rows[0], won: result.won })}`);
  return result;
}

const scenarios = only.split(',');
for (const s of scenarios.filter((x) => ['map', 'line', 'sale'].includes(x))) await measure(s === 'sale' ? 'map' : s, `warm-${s}`, '3s');
if (scenarios.some((x) => ['book', 'fight', 'sale'].includes(x))) await measure('book', 'warm-book');

const middle = (list) => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
const runs = {};
// Every scenario once, then again, so a slow minute on this machine hits all of them.
for (let i = 1; i <= Number(repeats); i += 1) {
  for (const s of scenarios) (runs[s] ??= []).push(await measure(s, `${s}-${i}`));
}
const summary = Object.fromEntries(scenarios.map((s) => [
  s, Object.fromEntries(Object.keys(runs[s][0]).map((k) => [k, Math.round(middle(runs[s].map((r) => r[k])) * 10) / 10])),
]));
console.table(summary);
console.log('Requests per second in each run:', Object.fromEntries(scenarios.map((s) => [s, runs[s].map((r) => Math.round(r.perSecond))])));
await writeFile(`${here}results/${name}.json`, `${JSON.stringify({
  at: new Date().toISOString(), machine: cpus()[0].model, load: loadavg()[0], k6: K6, vus: 50, median: summary, runs,
}, null, 2)}\n`);

api.send('exit');
await once(api, 'exit');
await redis.close();
await pool.end();

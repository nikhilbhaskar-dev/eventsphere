import { createPool, withTransaction } from '../../db.js';
import { ApiError, notFound } from '../../errors.js';
import { createEvent, getSeatMap, publishEvent, replaceSeatMap } from '../events/service.js';
import { checkNoDoubleSale, getSimulatedUsers, simulateRush } from './simulator.js';

const DAY = 24 * 60 * 60 * 1000;
const KEEP_RUNS = 10;
const CONNECTIONS = 5;
/** A live run updates its row every 400 ms. After this long without one, its server stopped. */
const IS_DEAD = "updated_at < now() - interval '20 seconds'";

const RUN_COLUMNS = `
  id, event_id AS "eventId", counters, result, created_at AS "createdAt", finished_at AS "finishedAt",
  CASE WHEN status = 'running' AND ${IS_DEAD} THEN 'failed' ELSE status END AS status`;

/** @returns {Promise<string | null>} the run in progress, so that visitors can share it */
export async function findRunningRun(db) {
  const { rows } = await db.query(`SELECT id FROM demo_runs WHERE status = 'running' AND NOT (${IS_DEAD})`);
  return rows[0]?.id ?? null;
}

export async function getRun(db, id) {
  const { rows } = await db.query(`SELECT ${RUN_COLUMNS} FROM demo_runs WHERE id = $1`, [id]);
  const run = rows[0];
  if (!run) throw notFound('Run');
  return { run, map: run.eventId ? await getSeatMap(db, run.eventId) : null };
}

/**
 * Starts a run and returns at once. The unique index allows one at a time, however
 * many servers there are.
 * @returns {Promise<{ id: string, done: Promise<void> }>} done is for tests
 */
export async function startRun({ pool, config }) {
  await pool.query(`UPDATE demo_runs SET status = 'failed' WHERE status = 'running' AND ${IS_DEAD}`);
  const { rows } = await pool.query('INSERT INTO demo_runs DEFAULT VALUES ON CONFLICT DO NOTHING RETURNING id');
  if (!rows[0]) throw new ApiError(409, 'DEMO_BUSY', 'A rush is already running');
  const { id } = rows[0];
  const done = execute(config, id).catch(async (err) => {
    console.error('Rush simulator failed:', err);
    await pool.query("UPDATE demo_runs SET status = 'failed', finished_at = now() WHERE id = $1", [id]).catch(() => {});
  });
  return { id, done };
}

async function execute({ databaseUrl, demo }, runId) {
  const pool = createPool(databaseUrl, { max: CONNECTIONS });
  try {
    await deleteOldRuns(pool);
    const { buyerIds, organizerId } = await getSimulatedUsers(pool, demo.buyers);
    const eventId = await createDemoEvent(pool, organizerId);
    await pool.query('UPDATE demo_runs SET event_id = $2, updated_at = now() WHERE id = $1', [runId, eventId]);
    const save = (counters) =>
      pool.query('UPDATE demo_runs SET counters = $2, updated_at = now() WHERE id = $1', [runId, JSON.stringify(counters)]);
    const counters = await simulateRush(pool, {
      eventId, buyerIds, arrivalMs: demo.arrivalMs, thinkMs: demo.thinkMs, deadlineMs: demo.deadlineMs, onProgress: save,
    });
    await save(counters);
    const result = await checkNoDoubleSale(pool, eventId, counters.latePayments);
    await pool.query("UPDATE demo_runs SET status = 'finished', result = $2, finished_at = now() WHERE id = $1", [
      runId,
      JSON.stringify(result),
    ]);
  } finally {
    await pool.end();
  }
}

/** 100 seats. Marked as a demo before it is published, so it never appears on the site. */
async function createDemoEvent(pool, organizerId) {
  const { id } = await createEvent(pool, organizerId, {
    title: 'Rush simulation', description: '', venue: 'Simulated hall', maxSeatsPerUser: 2, waitingRoomEnabled: false,
    startsAt: new Date(Date.now() + 30 * DAY), saleStartsAt: new Date(Date.now() - DAY),
  });
  await pool.query('UPDATE events SET is_demo = true WHERE id = $1', [id]);
  await replaceSeatMap(pool, id, organizerId, {
    tiers: [{ name: 'Front', pricePaise: 149900 }, { name: 'Standard', pricePaise: 79900 }],
    sections: [
      { name: 'Front', tier: 'Front', rows: 2, seatsPerRow: 20 },
      { name: 'Back', tier: 'Standard', rows: 3, seatsPerRow: 20 },
    ],
  });
  await publishEvent(pool, id, organizerId);
  return id;
}

/** Keeps the newest runs. Only ever deletes events marked as demos. */
async function deleteOldRuns(pool) {
  const { rows } = await pool.query(
    `SELECT d.id, d.event_id AS "eventId" FROM demo_runs d WHERE d.status <> 'running'
     ORDER BY d.created_at DESC OFFSET $1 LIMIT 20`,
    [KEEP_RUNS],
  );
  for (const { id, eventId } of rows) {
    await withTransaction(pool, async (tx) => {
      const event = await tx.query('SELECT 1 FROM events WHERE id = $1 AND is_demo FOR UPDATE', [eventId]);
      if (event.rowCount === 1) {
        const orders = 'SELECT id FROM orders WHERE event_id = $1';
        await tx.query("UPDATE seats SET state = 'available', order_id = NULL, hold_expires_at = NULL WHERE event_id = $1", [eventId]);
        await tx.query(`DELETE FROM refunds WHERE payment_id IN (SELECT id FROM payments WHERE order_id IN (${orders}))`, [eventId]);
        await tx.query(`DELETE FROM payments WHERE order_id IN (${orders})`, [eventId]);
        await tx.query(`DELETE FROM order_seats WHERE order_id IN (${orders})`, [eventId]);
        await tx.query('DELETE FROM orders WHERE event_id = $1', [eventId]);
        await tx.query('DELETE FROM seats WHERE event_id = $1', [eventId]);
        await tx.query('DELETE FROM events WHERE id = $1', [eventId]);
      }
      await tx.query('DELETE FROM demo_runs WHERE id = $1', [id]);
    });
  }
}

import pg from 'pg';

/** @param {string} connectionString */
export function createPool(connectionString, { max = 10 } = {}) {
  const pool = new pg.Pool({ connectionString, max, connectionTimeoutMillis: 5000 });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on('error', (err) => console.error('Idle database connection failed:', err.message));
  return pool;
}

const DEADLOCK = '40P01';
const MAX_TRIES = 3;

/**
 * Runs fn inside one transaction. Any error undoes everything fn did.
 * If Postgres reports a deadlock, fn runs again from the start, so it must only
 * touch the database. Our lock order should prevent deadlocks. This is the backup.
 * @template T
 * @param {pg.Pool} pool
 * @param {(client: pg.PoolClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withTransaction(pool, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await runOnce(pool, fn);
    } catch (err) {
      if (err.code !== DEADLOCK || attempt === MAX_TRIES) throw err;
      console.warn(`Deadlock, retrying (attempt ${attempt})`);
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 50 * attempt));
    }
  }
}

async function runOnce(pool, fn) {
  const client = await pool.connect();
  let broken;
  try {
    // Give up on a lock after 3 seconds, so a queue cannot use up every connection.
    await client.query("BEGIN; SET LOCAL lock_timeout = '3s'");
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    // If even ROLLBACK fails, discard the connection instead of reusing it.
    await client.query('ROLLBACK').catch((rollbackErr) => {
      broken = rollbackErr;
    });
    throw err;
  } finally {
    client.release(broken);
  }
}

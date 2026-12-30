const BATCH = 10;

/**
 * The same three functions as the SQS queue, on a Postgres table. Like SQS, taking
 * a message only hides it for a while. If we crash or fail, it comes back: after
 * 1, 2, 4 and 8 minutes. After 5 tries it stays in the table for a person to look at.
 * @param {import('pg').Pool} pool
 */
export function createPostgresQueue(pool) {
  return {
    /** Runs in the relay's transaction, so a message moves completely or not at all. */
    async send(messages, tx) {
      await tx.query(
        `INSERT INTO jobs (id, body, available_at)
         SELECT id, body, clock_timestamp() + delay * interval '1 second'
         FROM unnest($1::bigint[], $2::text[], $3::int[]) AS x (id, body, delay)
         ON CONFLICT (id) DO NOTHING`,
        [messages.map((m) => m.id), messages.map((m) => m.body), messages.map((m) => m.delaySeconds)],
      );
      return messages.map((m) => m.id);
    },
    async receive() {
      const { rows } = await pool.query(
        `UPDATE jobs SET attempts = attempts + 1, available_at = clock_timestamp() + 2 ^ attempts * interval '1 minute'
         WHERE id IN (
           SELECT id FROM jobs WHERE attempts < 5 AND available_at <= clock_timestamp()
           ORDER BY available_at LIMIT $1 FOR UPDATE SKIP LOCKED
         ) RETURNING id, body`,
        [BATCH],
      );
      return rows;
    },
    async remove(messages) {
      if (messages.length === 0) return;
      await pool.query('DELETE FROM jobs WHERE id = ANY($1::bigint[])', [messages.map((m) => m.id)]);
    },
    close() {},
  };
}

import { createHash } from 'node:crypto';
import { idempotencyKeySchema } from '@eventsphere/shared';
import { withTransaction } from './db.js';
import { ApiError } from './errors.js';

/**
 * Runs work once per key. A retry with the same key gets the first response back.
 *
 * The key is saved in the same transaction as the work, so either both exist or
 * neither does. A simultaneous duplicate waits at the INSERT until the first one
 * finishes. Failed work saves nothing, so the same key can be tried again.
 *
 * @param {import('pg').Pool} pool
 * @param {import('express').Request} req a signed-in request with an Idempotency-Key header
 * @param {unknown} input validated input, compared to detect a reused key
 * @param {(tx: import('pg').PoolClient) => Promise<{ status: number, body: object }>} work
 * @returns {Promise<{ status: number, body: object, replayed: boolean }>}
 */
export function runIdempotent(pool, req, input, work) {
  const key = req.get('idempotency-key');
  if (!idempotencyKeySchema.safeParse(key).success) {
    throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header of 8 to 100 letters, digits or dashes');
  }
  const requestHash = createHash('sha256')
    .update(JSON.stringify([req.method, req.baseUrl + req.path, input]))
    .digest();

  return withTransaction(pool, async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [req.user.id, key, requestHash],
    );
    if (inserted.rowCount === 0) {
      const { rows } = await tx.query(
        'SELECT request_hash, status_code, response FROM idempotency_keys WHERE user_id = $1 AND key = $2',
        [req.user.id, key],
      );
      if (!rows[0].request_hash.equals(requestHash)) {
        throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'This key was already used for a different request');
      }
      return { status: rows[0].status_code, body: rows[0].response, replayed: true };
    }
    const { status, body } = await work(tx);
    await tx.query(
      'UPDATE idempotency_keys SET status_code = $3, response = $4 WHERE user_id = $1 AND key = $2',
      [req.user.id, key, status, JSON.stringify(body)],
    );
    return { status, body, replayed: false };
  });
}

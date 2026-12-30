import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { getSeatMap, isPublicEvent } from './service.js';

const compress = promisify(gzip);

/**
 * Everyone who watches an event asks for the same seat map every 2 seconds. This
 * builds it once, shares the finished bytes for a moment, and then forgets it.
 *
 * The map may be up to maxAgeMs old. That is safe, because it is only a picture:
 * holding a seat always checks Postgres. It is kept in this process and not in
 * Redis, because fetching and decoding a big value is the cost being avoided.
 * Each API process would build its own copy, at most once per maxAgeMs.
 *
 * @param {import('pg').Pool} pool
 * @param {number} maxAgeMs
 */
export function createSeatMapCache(pool, maxAgeMs) {
  /** @type {Map<string, Promise<{ plain: Buffer, gzipped: Buffer, etag: string } | null>>} */
  const maps = new Map();

  async function build(eventId) {
    // Drafts are never shared. Only their organizer may see them.
    if (!(await isPublicEvent(pool, eventId))) return null;
    const plain = Buffer.from(JSON.stringify(await getSeatMap(pool, eventId)));
    return {
      plain,
      gzipped: await compress(plain),
      etag: `W/"${createHash('sha1').update(plain).digest('base64url')}"`,
    };
  }

  /**
   * Requests that arrive while a map is being built wait for that one, so many
   * viewers at the same moment still cause one query.
   * @param {string} eventId
   * @returns {Promise<{ plain: Buffer, gzipped: Buffer, etag: string } | null>} null if the event is not public
   */
  return function getPublicSeatMap(eventId) {
    let map = maps.get(eventId);
    if (!map) {
      map = build(eventId);
      maps.set(eventId, map);
      const forget = () => maps.delete(eventId);
      map.then(
        (found) => (found && maxAgeMs > 0 ? setTimeout(forget, maxAgeMs).unref() : forget()),
        forget, // a failure is never remembered
      );
    }
    return map;
  };
}

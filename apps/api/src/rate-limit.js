import { ApiError } from './errors.js';

/**
 * Counts attempts in fixed time windows. Uses Redis so that all API processes
 * share one count, and falls back to this process's memory if Redis is down.
 * @param {import('redis').RedisClientType | null} redis
 */
export function createRateLimiter(redis) {
  /** @type {Map<string, { count: number, resetAt: number }>} */
  const memory = new Map();

  function countInMemory(key, windowSeconds) {
    const now = Date.now();
    if (memory.size > 10_000) {
      for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
    }
    let entry = memory.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowSeconds * 1000 };
      memory.set(key, entry);
    }
    entry.count += 1;
    return entry.count;
  }

  async function count(key, windowSeconds) {
    if (!redis?.isReady) return countInMemory(key, windowSeconds);
    try {
      // One transaction, so a counter can never be left without an expiry.
      const [n] = await redis.multi().incr(key).expire(key, windowSeconds, 'NX').exec();
      return Number(n);
    } catch {
      return countInMemory(key, windowSeconds);
    }
  }

  /**
   * @param {string} name what is limited, for example "login:ip"
   * @param {string} subject who is limited
   * @param {{ limit: number, windowSeconds: number }} rule
   */
  return async function limit(name, subject, { limit: max, windowSeconds }) {
    if ((await count(`rate:${name}:${subject}`, windowSeconds)) > max) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Wait a few minutes and try again.');
    }
  };
}

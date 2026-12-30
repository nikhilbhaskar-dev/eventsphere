import { createHash, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../errors.js';

const hash = (text) => createHash('sha256').update(text).digest();

/**
 * In production, only our website on Vercel may call the API. Vercel adds a secret
 * header to every request it forwards. Without this, anyone could call the server
 * directly and invent the visitor's IP address, which the rate limits rely on.
 *
 * Vercel replaces X-Forwarded-For with the visitor's address. Every proxy after it
 * adds one more to the end, so the first is the visitor, however many follow.
 * @param {string | undefined} secret nothing is checked without one (local development)
 */
export function requireProxy(secret) {
  if (!secret) return (_req, _res, next) => next();
  const expected = hash(secret);
  return (req, _res, next) => {
    // Hashing first makes both sides the same length, which the safe comparison needs.
    if (!timingSafeEqual(hash(req.get('x-origin-secret') ?? ''), expected)) {
      throw new ApiError(403, 'NOT_FROM_WEBSITE', 'Use the EventSphere website');
    }
    const [visitor] = (req.get('x-forwarded-for') ?? '').split(',');
    if (visitor) req.headers['x-forwarded-for'] = visitor.trim();
    next();
  };
}

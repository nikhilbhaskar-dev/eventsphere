import { createHmac, timingSafeEqual } from 'node:crypto';

// The prefix keeps passes and tickets apart, although they share one secret.
const signatureFor = ({ eventId, userId, until }, secret) =>
  createHmac('sha256', secret).update(`waiting-room.${eventId}.${userId}.${until}`).digest('base64url');

/** Lets one user choose seats for one event until a fixed time (in milliseconds). */
export const createPass = (claim, secret) => `${claim.until}.${signatureFor(claim, secret)}`;

/** Needs no Redis, so people who are already in keep going if Redis stops. */
export function isValidPass(pass, { eventId, userId }, secret, now = Date.now()) {
  const [until, signature, ...rest] = (pass ?? '').split('.');
  if (!/^\d{1,16}$/.test(until) || !signature || rest.length > 0 || Number(until) <= now) return false;
  const expected = Buffer.from(signatureFor({ eventId, userId, until }, secret));
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

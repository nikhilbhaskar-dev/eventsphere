import { createHmac, timingSafeEqual } from 'node:crypto';

/** @param {string | Buffer} message @param {string} secret */
export const sign = (message, secret) => createHmac('sha256', secret).update(message).digest('hex');

/** Compares in constant time, so response times reveal nothing about the right signature. */
export function isSignedBy(message, signature, secret) {
  const expected = Buffer.from(sign(message, secret));
  const actual = Buffer.from(String(signature ?? ''));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

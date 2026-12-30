import { createHmac, timingSafeEqual } from 'node:crypto';
import { idSchema } from '@eventsphere/shared';

const VERSION = 'ES1';

const signatureFor = (ticketId, secret) =>
  createHmac('sha256', secret).update(`${VERSION}.${ticketId}`).digest('base64url');

/**
 * The text inside the QR code: version, ticket ID, signature. Nothing personal.
 * The signature means a valid code cannot be made without the server's secret.
 */
export const createTicketCode = (ticketId, secret) => `${VERSION}.${ticketId}.${signatureFor(ticketId, secret)}`;

/** @returns {string | null} the ticket ID, or null if we did not make this code */
export function readTicketCode(code, secret) {
  const [version, ticketId, signature, ...rest] = code.trim().split('.');
  if (version !== VERSION || rest.length > 0 || !signature || !idSchema.safeParse(ticketId).success) return null;
  const expected = Buffer.from(signatureFor(ticketId, secret));
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? ticketId : null;
}

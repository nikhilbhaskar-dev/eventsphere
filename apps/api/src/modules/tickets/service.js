import QRCode from 'qrcode';
import { withTransaction } from '../../db.js';
import { ApiError, notFound } from '../../errors.js';
import { lockOrder } from '../booking/service.js';
import { createTicketCode, readTicketCode } from './code.js';
import { createTicketPdf, formatEventTime } from './pdf.js';

const seatName = (s) => `${s.section}, row ${s.rowLabel}, seat ${s.seatNumber}`;
const fileKey = (orderId) => `${orderId}.pdf`;

// --- Issuing, done by the worker ---

/**
 * Creates the tickets of a confirmed order. Safe to repeat. The order is locked,
 * so a cancellation happens either before this (no tickets) or after it (voided).
 * @returns {Promise<boolean>} false if the order is no longer confirmed
 */
export function issueTickets(pool, orderId) {
  return withTransaction(pool, async (tx) => {
    const order = await lockOrder(tx, orderId);
    if (order.status !== 'confirmed') return false;
    await tx.query(
      `INSERT INTO tickets (order_id, seat_id, event_id)
       SELECT order_id, seat_id, $2 FROM order_seats WHERE order_id = $1 ORDER BY seat_id
       ON CONFLICT (order_id, seat_id) DO NOTHING`,
      [orderId, order.eventId],
    );
    return true;
  });
}

async function readTickets(db, orderId) {
  const { rows } = await db.query(
    `SELECT t.id, t.checked_in_at AS "checkedInAt", s.section, s.row_label AS "rowLabel", s.seat_number AS "seatNumber"
     FROM tickets t JOIN seats s ON s.id = t.seat_id
     WHERE t.order_id = $1 AND t.status = 'valid' ORDER BY s.id`,
    [orderId],
  );
  return rows;
}

/** @returns {Promise<{ order: object, tickets: object[], pdf: Buffer } | null>} null if no ticket is valid */
async function makePdf(db, secret, orderId) {
  const { rows } = await db.query(
    `SELECT u.email, u.name, e.title, e.venue, e.starts_at AS "startsAt"
     FROM orders o JOIN users u ON u.id = o.user_id JOIN events e ON e.id = o.event_id WHERE o.id = $1`,
    [orderId],
  );
  const order = rows[0];
  const tickets = await readTickets(db, orderId);
  if (tickets.length === 0) return null;
  const pdf = await createTicketPdf({
    ...order,
    tickets: tickets.map((t) => ({ code: createTicketCode(t.id, secret), seat: seatName(t) })),
  });
  return { order, tickets, pdf };
}

/**
 * Issues the tickets, stores the PDF and emails it. Every step can be repeated.
 * Without storage or a mailer, those steps are skipped: buyers still get their
 * tickets on the website.
 */
export async function deliverOrder({ pool, storage, mailer, config }, orderId) {
  if (!(await issueTickets(pool, orderId))) return 'not_confirmed';
  if (!storage && !mailer) return 'delivered';
  const made = await makePdf(pool, config.ticketSecret, orderId);
  if (!made) return 'not_confirmed'; // cancelled a moment ago
  const { order, tickets, pdf } = made;
  if (storage) await storage.put(fileKey(orderId), pdf);
  if (!mailer) return 'delivered';
  await sendOnce(pool, `order-confirmed:${orderId}`, () =>
    mailer.send({
      // An object, so a name can never add extra recipients.
      to: { name: order.name, address: order.email },
      subject: `Your tickets for ${order.title}`,
      text: [
        `Hello ${order.name},`,
        `Your seats for ${order.title} are confirmed.`,
        [formatEventTime(order.startsAt), order.venue, ...tickets.map(seatName)].join('\n'),
        `Your tickets are attached. You can also open them here:\n${config.webOrigin}/orders/${orderId}`,
      ].join('\n\n'),
      attachments: [{ filename: 'tickets.pdf', content: pdf, contentType: 'application/pdf' }],
    }),
  );
  return 'delivered';
}

/**
 * Sends an email unless it was already sent. If we stop between sending and
 * recording it, the email goes out twice. That small gap cannot be closed,
 * because a mail server cannot take part in our transaction.
 */
async function sendOnce(pool, key, send) {
  const claim = await pool.query(
    `INSERT INTO email_log (dedupe_key, claimed_at) VALUES ($1, clock_timestamp())
     ON CONFLICT (dedupe_key) DO UPDATE SET claimed_at = clock_timestamp()
       WHERE email_log.sent_at IS NULL AND email_log.claimed_at < clock_timestamp() - interval '60 seconds'
     RETURNING 1`,
    [key],
  );
  if (claim.rowCount === 0) {
    const { rows } = await pool.query('SELECT sent_at FROM email_log WHERE dedupe_key = $1', [key]);
    if (rows[0]?.sent_at) return;
    // Another worker is sending it. Keep our message, in case that worker crashes.
    throw new Error(`Email ${key} is being sent by another worker`);
  }
  try {
    await send();
  } catch (err) {
    await pool.query('DELETE FROM email_log WHERE dedupe_key = $1 AND sent_at IS NULL', [key]);
    throw err;
  }
  await pool.query('UPDATE email_log SET sent_at = clock_timestamp() WHERE dedupe_key = $1', [key]);
}

/**
 * Cancels tickets together with their order. The order must be locked.
 * @param {{ evenIfUsed?: boolean }} options true when the organizer cancels the whole event
 */
export async function voidTickets(tx, orderIds, { evenIfUsed = false } = {}) {
  // Waits for a check-in that is in progress, then sees its result.
  const { rows } = await tx.query(
    'SELECT checked_in_at FROM tickets WHERE order_id = ANY($1) ORDER BY id FOR UPDATE',
    [orderIds],
  );
  if (!evenIfUsed && rows.some((t) => t.checked_in_at)) {
    throw new ApiError(409, 'ALREADY_CHECKED_IN', 'A ticket from this order was already used at the gate');
  }
  await tx.query("UPDATE tickets SET status = 'void' WHERE order_id = ANY($1)", [orderIds]);
}

// --- For the buyer ---

async function requireOwnOrder(db, orderId, userId) {
  const { rowCount } = await db.query('SELECT 1 FROM orders WHERE id = $1 AND user_id = $2', [orderId, userId]);
  if (rowCount === 0) throw notFound('Order');
}

export async function listTickets(db, { orderId, userId, secret }) {
  await requireOwnOrder(db, orderId, userId);
  const tickets = await readTickets(db, orderId);
  return Promise.all(
    tickets.map(async (t) => {
      const code = createTicketCode(t.id, secret);
      return {
        id: t.id,
        seat: seatName(t),
        checkedInAt: t.checkedInAt,
        code,
        qrSvg: await QRCode.toString(code, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }),
      };
    }),
  );
}

export async function downloadTickets(db, storage, { orderId, userId, secret }) {
  await requireOwnOrder(db, orderId, userId);
  if (!storage) {
    const made = await makePdf(db, secret, orderId);
    if (!made) throw notFound('Ticket');
    return { data: made.pdf };
  }
  if ((await readTickets(db, orderId)).length === 0) throw notFound('Ticket');
  const file = await storage.download(fileKey(orderId), 'eventsphere-tickets.pdf');
  if (!file) throw notFound('Ticket');
  return file;
}

// --- At the gate ---

/** Gate staff of this event, or its organizer. Everyone else gets a 404. */
async function requireGateAccess(db, eventId, userId) {
  const { rowCount } = await db.query(
    `SELECT 1 FROM events e WHERE e.id = $1 AND (e.organizer_id = $2
       OR EXISTS (SELECT 1 FROM event_staff s WHERE s.event_id = e.id AND s.user_id = $2))`,
    [eventId, userId],
  );
  if (rowCount === 0) throw notFound('Event');
}

/**
 * Lets a ticket in once. The WHERE clause and the row lock taken by UPDATE decide
 * everything: of two scans at the same moment, the second one waits, checks the
 * condition again, and changes nothing.
 */
export async function checkIn(db, { eventId, userId, code, secret }) {
  await requireGateAccess(db, eventId, userId);
  const ticketId = readTicketCode(code, secret);
  if (!ticketId) throw new ApiError(400, 'NOT_A_TICKET', 'This code is not an EventSphere ticket');

  const updated = await db.query(
    `UPDATE tickets SET checked_in_at = clock_timestamp(), checked_in_by = $3
     WHERE id = $1 AND event_id = $2 AND status = 'valid' AND checked_in_at IS NULL`,
    [ticketId, eventId, userId],
  );
  const { rows } = await db.query(
    `SELECT t.event_id AS "eventId", t.status, t.checked_in_at AS "checkedInAt",
            s.section, s.row_label AS "rowLabel", s.seat_number AS "seatNumber", u.name
     FROM tickets t JOIN seats s ON s.id = t.seat_id
     JOIN orders o ON o.id = t.order_id JOIN users u ON u.id = o.user_id WHERE t.id = $1`,
    [ticketId],
  );
  const ticket = rows[0];
  // Says nothing about the other event's ticket holder.
  if (!ticket || ticket.eventId !== eventId) throw new ApiError(409, 'WRONG_EVENT', 'This ticket is for a different event');
  const details = { seat: seatName(ticket), name: ticket.name, checkedInAt: ticket.checkedInAt };
  if (updated.rowCount === 1) return details;
  if (ticket.status === 'void') throw new ApiError(409, 'TICKET_VOID', 'This ticket was cancelled', { seat: details.seat });
  throw new ApiError(409, 'ALREADY_CHECKED_IN', 'This ticket was already used', details);
}

/** Events this user can check tickets for. */
export async function listGateEvents(db, userId) {
  const { rows } = await db.query(
    `SELECT e.id, e.title, e.venue, e.starts_at AS "startsAt",
            (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status = 'valid') AS "ticketCount",
            (SELECT count(*)::int FROM tickets t WHERE t.event_id = e.id AND t.status = 'valid' AND t.checked_in_at IS NOT NULL) AS "checkedInCount"
     FROM events e
     WHERE e.status = 'published' AND (e.organizer_id = $1
       OR EXISTS (SELECT 1 FROM event_staff s WHERE s.event_id = e.id AND s.user_id = $1))
     ORDER BY e.starts_at, e.id LIMIT 100`,
    [userId],
  );
  return rows;
}

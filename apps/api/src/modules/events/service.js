import { layoutSeats } from '@eventsphere/shared';
import { withTransaction } from '../../db.js';
import { ApiError, notFound } from '../../errors.js';
import { closeEventOrders } from '../payments/service.js';

const EVENT_COLUMNS = `
  e.id, e.organizer_id AS "organizerId", e.title, e.description, e.venue,
  e.starts_at AS "startsAt", e.sale_starts_at AS "saleStartsAt",
  e.status, e.max_seats_per_user AS "maxSeatsPerUser",
  e.waiting_room_enabled AS "waitingRoomEnabled"`;

const SUMMARY_COLUMNS = `${EVENT_COLUMNS},
  (SELECT count(*)::int FROM seats s WHERE s.event_id = e.id) AS "seatCount",
  (SELECT min(price_paise) FROM price_tiers t WHERE t.event_id = e.id) AS "fromPaise"`;

const COLUMN_FOR = {
  title: 'title',
  description: 'description',
  venue: 'venue',
  startsAt: 'starts_at',
  saleStartsAt: 'sale_starts_at',
  maxSeatsPerUser: 'max_seats_per_user',
  waitingRoomEnabled: 'waiting_room_enabled',
};

export async function listPublishedEvents(db) {
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLUMNS} FROM events e
     WHERE e.status = 'published' AND e.starts_at > now() AND NOT e.is_demo
     ORDER BY e.starts_at, e.id LIMIT 100`,
  );
  return rows;
}

export async function listOrganizerEvents(db, organizerId) {
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLUMNS} FROM events e
     WHERE e.organizer_id = $1 ORDER BY e.created_at DESC, e.id LIMIT 200`,
    [organizerId],
  );
  return rows;
}

/** Drafts are visible only to their organizer. Everyone else gets a 404. */
export async function getVisibleEvent(db, eventId, userId) {
  const { rows } = await db.query(
    `SELECT ${SUMMARY_COLUMNS} FROM events e
     WHERE e.id = $1 AND NOT e.is_demo AND (e.status <> 'draft' OR e.organizer_id = $2)`,
    [eventId, userId ?? null],
  );
  if (!rows[0]) throw notFound('Event');
  return rows[0];
}

/** True if anyone may see this event. */
export async function isPublicEvent(db, eventId) {
  const { rowCount } = await db.query("SELECT 1 FROM events WHERE id = $1 AND status <> 'draft' AND NOT is_demo", [eventId]);
  return rowCount === 1;
}

/**
 * Loads an event only if this organizer owns it. A 404 hides other people's events.
 * Inside a transaction, forUpdate makes competing changes to the event wait.
 */
export async function getOwnedEvent(db, eventId, organizerId, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT ${EVENT_COLUMNS} FROM events e
     WHERE e.id = $1 AND e.organizer_id = $2 ${forUpdate ? 'FOR UPDATE' : ''}`,
    [eventId, organizerId],
  );
  if (!rows[0]) throw notFound('Event');
  return rows[0];
}

function requireDraft(event) {
  if (event.status !== 'draft') {
    throw new ApiError(409, 'EVENT_LOCKED', 'Only draft events can be changed');
  }
}

export async function createEvent(db, organizerId, input) {
  const { rows } = await db.query(
    `INSERT INTO events AS e
       (organizer_id, title, description, venue, starts_at, sale_starts_at, max_seats_per_user, waiting_room_enabled)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${EVENT_COLUMNS}`,
    [
      organizerId,
      input.title,
      input.description,
      input.venue,
      input.startsAt,
      input.saleStartsAt,
      input.maxSeatsPerUser,
      input.waitingRoomEnabled ?? false,
    ],
  );
  return rows[0];
}

export function updateEvent(pool, eventId, organizerId, changes) {
  return withTransaction(pool, async (tx) => {
    const event = await getOwnedEvent(tx, eventId, organizerId, { forUpdate: true });
    requireDraft(event);
    // Only one date may have been sent, so compare against the saved one.
    const merged = { ...event, ...changes };
    if (new Date(merged.saleStartsAt) >= new Date(merged.startsAt)) {
      throw new ApiError(400, 'INVALID_INPUT', 'Some fields need attention', [
        { path: 'saleStartsAt', message: 'Sales must open before the event starts' },
      ]);
    }
    // Column names come from COLUMN_FOR, never from the request.
    const fields = Object.keys(changes);
    const assignments = fields.map((f, i) => `${COLUMN_FOR[f]} = $${i + 2}`).join(', ');
    const { rows } = await tx.query(
      `UPDATE events AS e SET ${assignments} WHERE e.id = $1 RETURNING ${EVENT_COLUMNS}`,
      [eventId, ...fields.map((f) => changes[f])],
    );
    return rows[0];
  });
}

/** Replaces the whole seat map. All seats are saved, or none are. */
export function replaceSeatMap(pool, eventId, organizerId, { tiers, sections }) {
  const seats = layoutSeats(sections);
  return withTransaction(pool, async (tx) => {
    requireDraft(await getOwnedEvent(tx, eventId, organizerId, { forUpdate: true }));
    await tx.query('DELETE FROM seats WHERE event_id = $1', [eventId]);
    await tx.query('DELETE FROM price_tiers WHERE event_id = $1', [eventId]);
    await tx.query(
      `INSERT INTO price_tiers (event_id, name, price_paise)
       SELECT $1, * FROM unnest($2::text[], $3::int[])`,
      [eventId, tiers.map((t) => t.name), tiers.map((t) => t.pricePaise)],
    );
    // One statement for all seats, instead of one network trip per seat.
    await tx.query(
      `INSERT INTO seats (event_id, tier_id, section, row_label, seat_number, x, y)
       SELECT $1, t.id, s.section, s.row_label, s.seat_number, s.x, s.y
       FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::int[], $7::int[])
         WITH ORDINALITY AS s (section, tier, row_label, seat_number, x, y, position)
       JOIN price_tiers t ON t.event_id = $1 AND t.name = s.tier
       ORDER BY s.position`,
      [
        eventId,
        seats.map((s) => s.section),
        seats.map((s) => s.tier),
        seats.map((s) => s.rowLabel),
        seats.map((s) => s.seatNumber),
        seats.map((s) => s.x),
        seats.map((s) => s.y),
      ],
    );
    return { seatCount: seats.length };
  });
}

export function publishEvent(pool, eventId, organizerId) {
  return withTransaction(pool, async (tx) => {
    const event = await getOwnedEvent(tx, eventId, organizerId, { forUpdate: true });
    requireDraft(event);
    if (event.startsAt <= new Date()) {
      throw new ApiError(409, 'EVENT_IN_PAST', 'Choose a start time in the future before publishing');
    }
    const { rows } = await tx.query('SELECT 1 FROM seats WHERE event_id = $1 LIMIT 1', [eventId]);
    if (!rows[0]) throw new ApiError(409, 'NO_SEATS', 'Add a seat map before publishing');
    return setStatus(tx, eventId, 'published');
  });
}

export function cancelEvent(pool, eventId, organizerId) {
  return withTransaction(pool, async (tx) => {
    const event = await getOwnedEvent(tx, eventId, organizerId, { forUpdate: true });
    if (event.status === 'cancelled') return event;
    await closeEventOrders(tx, eventId);
    return setStatus(tx, eventId, 'cancelled');
  });
}

async function setStatus(tx, eventId, status) {
  const { rows } = await tx.query(
    `UPDATE events AS e SET status = $2 WHERE e.id = $1 RETURNING ${EVENT_COLUMNS}`,
    [eventId, status],
  );
  return rows[0];
}

/** An expired hold is reported as available, even if no job has cleaned it up. */
export async function getSeatMap(db, eventId) {
  const [tiers, seats] = await Promise.all([
    db.query(
      `SELECT id, name, price_paise AS "pricePaise" FROM price_tiers
       WHERE event_id = $1 ORDER BY price_paise DESC, name`,
      [eventId],
    ),
    db.query(
      `SELECT id, tier_id AS "tierId", section, row_label AS "rowLabel",
              seat_number AS "seatNumber", x, y,
              CASE WHEN state = 'held' AND hold_expires_at <= now() THEN 'available' ELSE state END AS state
       FROM seats WHERE event_id = $1 ORDER BY id`,
      [eventId],
    ),
  ]);
  return { tiers: tiers.rows, seats: seats.rows };
}

export async function listStaff(db, eventId) {
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.email FROM event_staff s JOIN users u ON u.id = s.user_id
     WHERE s.event_id = $1 ORDER BY u.name, u.id`,
    [eventId],
  );
  return rows;
}

export async function addStaff(db, eventId, email) {
  const { rows } = await db.query('SELECT id, name, email FROM users WHERE email = $1', [email]);
  if (!rows[0]) throw new ApiError(404, 'NO_SUCH_USER', 'No account uses this email. Ask them to sign up first.');
  await db.query('INSERT INTO event_staff (event_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
    eventId,
    rows[0].id,
  ]);
  return rows[0];
}

export async function removeStaff(db, eventId, userId) {
  await db.query('DELETE FROM event_staff WHERE event_id = $1 AND user_id = $2', [eventId, userId]);
}

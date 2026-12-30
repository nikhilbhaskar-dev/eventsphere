import { countWaitingRoom } from '../waiting-room/service.js';
import { getOwnedEvent } from './service.js';

/** Sales, money and check-ins for one event. Every number comes from Postgres, except the waiting room. */
export async function getDashboard({ pool, redis }, eventId, organizerId) {
  const event = await getOwnedEvent(pool, eventId, organizerId);
  const [tiers, orders, refunds, tickets, waitingRoom] = await Promise.all([
    // Revenue uses the price each buyer paid, and only sales that still stand.
    pool.query(
      `SELECT t.id, t.name, t.price_paise AS "pricePaise", count(s.id)::int AS seats,
              (count(*) FILTER (WHERE s.state = 'sold'))::int AS sold,
              (count(*) FILTER (WHERE s.state = 'held' AND s.hold_expires_at > now()))::int AS held,
              COALESCE(sum(os.price_paise), 0)::bigint::text AS revenue
       FROM price_tiers t JOIN seats s ON s.tier_id = t.id
       LEFT JOIN order_seats os ON os.seat_id = s.id AND os.sold_at IS NOT NULL AND os.released_at IS NULL
       WHERE t.event_id = $1 GROUP BY t.id ORDER BY t.price_paise DESC, t.name`,
      [eventId],
    ),
    pool.query("SELECT count(*)::int AS n FROM orders WHERE event_id = $1 AND status = 'confirmed'", [eventId]),
    pool.query(
      `SELECT COALESCE(sum(r.amount_paise) FILTER (WHERE r.status = 'processed'), 0)::bigint::text AS done,
              COALESCE(sum(r.amount_paise) FILTER (WHERE r.status IN ('requested', 'submitted')), 0)::bigint::text AS pending,
              COALESCE(sum(r.amount_paise) FILTER (WHERE r.status = 'failed'), 0)::bigint::text AS failed
       FROM refunds r JOIN payments p ON p.id = r.payment_id JOIN orders o ON o.id = p.order_id WHERE o.event_id = $1`,
      [eventId],
    ),
    pool.query(
      `SELECT count(*)::int AS total, count(checked_in_at)::int AS "checkedIn"
       FROM tickets WHERE event_id = $1 AND status = 'valid'`,
      [eventId],
    ),
    event.waitingRoomEnabled ? countWaitingRoom(redis, eventId) : null,
  ]);
  const byTier = tiers.rows.map(({ revenue, ...t }) => ({ ...t, revenuePaise: Number(revenue) }));
  const sum = (field) => byTier.reduce((total, t) => total + t[field], 0);
  return {
    seats: { total: sum('seats'), sold: sum('sold'), held: sum('held') },
    revenuePaise: sum('revenuePaise'),
    orderCount: orders.rows[0].n,
    refunds: {
      donePaise: Number(refunds.rows[0].done),
      pendingPaise: Number(refunds.rows[0].pending),
      failedPaise: Number(refunds.rows[0].failed),
    },
    tickets: tickets.rows[0],
    tiers: byTier,
    waitingRoom,
  };
}

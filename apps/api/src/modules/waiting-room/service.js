import { LIMITS } from '@eventsphere/shared';
import { ApiError, notFound } from '../../errors.js';
import { createPass, isValidPass } from './pass.js';

/*
 * Redis runs a script from start to end without anything else in between, so two
 * requests can never hand out the same place or let in too many people.
 *
 * waiting: user -> place number, taken from a counter, so nobody shares a place
 * active:  user -> time their pass ends
 * seen:    user -> last time their page asked
 *
 * There is no timer. Every page that asks for its place also moves the line.
 */
const VISIT = `
local waiting, active, seen, counter, lastBatch = KEYS[1], KEYS[2], KEYS[3], KEYS[4], KEYS[5]
local user, isOpen = ARGV[1], ARGV[2] == '1'
local maxActive, batchSize, batchMs = tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
local passMs, absentMs = tonumber(ARGV[6]), tonumber(ARGV[7])
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

redis.call('ZREMRANGEBYSCORE', active, '-inf', now)
if not redis.call('ZSCORE', active, user) then
  if not redis.call('ZSCORE', waiting, user) then
    redis.call('ZADD', waiting, redis.call('INCR', counter), user)
  end
  redis.call('HSET', seen, user, now)
end

if isOpen and now - tonumber(redis.call('GET', lastBatch) or 0) >= batchMs then
  redis.call('SET', lastBatch, now)
  local room = math.min(batchSize, maxActive - redis.call('ZCARD', active))
  local looked = 0
  while room > 0 and looked < 500 do
    local nextUser = redis.call('ZPOPMIN', waiting)[1]
    if not nextUser then break end
    looked = looked + 1
    -- Someone who closed the page long ago does not use up a turn.
    if now - tonumber(redis.call('HGET', seen, nextUser) or 0) <= absentMs then
      redis.call('ZADD', active, now + passMs, nextUser)
      room = room - 1
    end
    redis.call('HDEL', seen, nextUser)
  end
end

for _, key in ipairs(KEYS) do redis.call('EXPIRE', key, 86400) end
local activeUntil = redis.call('ZSCORE', active, user)
if activeUntil then return {1, activeUntil, '0'} end
return {0, tostring(redis.call('ZRANK', waiting, user) + 1), tostring(redis.call('ZCARD', waiting))}
`;

// The braces keep one event's keys together if Redis is ever split over servers.
const keysFor = (eventId) =>
  ['waiting', 'active', 'seen', 'counter', 'last-batch'].map((name) => `room:{${eventId}}:${name}`);

const paused = () =>
  new ApiError(503, 'WAITING_ROOM_PAUSED', 'The line is paused for a moment. Keep this page open and it will continue.');

async function readEvent(db, eventId) {
  const { rows } = await db.query(
    `SELECT status, waiting_room_enabled AS "hasRoom", starts_at <= now() AS started, sale_starts_at <= now() AS "saleOpen",
            sale_starts_at - make_interval(mins => $2) <= now() AS "lineOpen"
     FROM events WHERE id = $1 AND NOT is_demo`,
    [eventId, LIMITS.LINE_OPENS_MINUTES_BEFORE],
  );
  if (!rows[0] || rows[0].status === 'draft') throw notFound('Event');
  return rows[0];
}

/**
 * Joins the line, or reports the caller's place in it. Asking again never changes
 * a place. If Redis loses its data, asking again rejoins.
 * @returns {Promise<{ state: 'admitted', pass: string, secondsLeft: number }
 *   | { state: 'waiting', position: number, total: number, saleOpen: boolean }>}
 */
export async function visitWaitingRoom({ pool, redis, config }, { eventId, userId }) {
  const event = await readEvent(pool, eventId);
  if (!event.hasRoom) throw new ApiError(409, 'NO_WAITING_ROOM', 'This event has no waiting room');
  if (event.status === 'cancelled') throw new ApiError(409, 'EVENT_CANCELLED', 'This event was cancelled');
  if (event.started) throw new ApiError(409, 'SALE_ENDED', 'Sales ended when the event started');
  if (!event.lineOpen) {
    throw new ApiError(403, 'LINE_NOT_OPEN', `The line opens ${LIMITS.LINE_OPENS_MINUTES_BEFORE} minutes before sales`);
  }
  if (!redis?.isReady) throw paused();
  const { maxActive, batchSize, batchMs, passMs, absentMs } = config.waitingRoom;
  let reply;
  try {
    reply = await redis.eval(VISIT, {
      keys: keysFor(eventId),
      arguments: [userId, event.saleOpen ? '1' : '0', ...[maxActive, batchSize, batchMs, passMs, absentMs].map(String)],
    });
  } catch (err) {
    console.error('Waiting room failed:', err.message);
    throw paused();
  }
  const [admitted, first, total] = reply;
  if (Number(admitted) !== 1) {
    return { state: 'waiting', position: Number(first), total: Number(total), saleOpen: event.saleOpen };
  }
  const until = Number(first);
  return {
    state: 'admitted',
    pass: createPass({ eventId, userId, until }, config.ticketSecret),
    secondsLeft: Math.max(0, Math.floor((until - Date.now()) / 1000)),
  };
}

/** Stops people without a pass before any seat is locked. The setting cannot change after publishing. */
export async function requirePass({ pool, config }, { eventId, userId, pass }) {
  const { rows } = await pool.query('SELECT 1 FROM events WHERE id = $1 AND waiting_room_enabled', [eventId]);
  if (rows[0] && !isValidPass(pass, { eventId, userId }, config.ticketSecret)) {
    throw new ApiError(403, 'QUEUE_PASS_REQUIRED', 'Your turn to choose seats has ended or has not started. Join the line.');
  }
}

/** Someone got their seats, so the next person can come in sooner. Not essential. */
export async function giveUpTurn(redis, { eventId, userId }) {
  if (!redis?.isReady) return;
  await redis.zRem(keysFor(eventId)[1], userId).catch(() => {});
}

/** @returns {Promise<{ waiting: number, choosing: number } | null>} null if Redis cannot say */
export async function countWaitingRoom(redis, eventId) {
  if (!redis?.isReady) return null;
  const [waiting, active] = keysFor(eventId);
  try {
    const [w, a] = await Promise.all([redis.zCard(waiting), redis.zCount(active, Date.now(), '+inf')]);
    return { waiting: w, choosing: a };
  } catch {
    return null;
  }
}

import { formatPaise, LIMITS } from '@eventsphere/shared';
import { useCallback, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { SeatMap } from '../components/SeatMap.jsx';
import { WaitingRoom } from '../components/WaitingRoom.jsx';
import { ErrorNote, Loading, StatusTag } from '../components/ui.jsx';
import { apiOnce } from '../lib/api.js';
import { formatFull, formatShort } from '../lib/dates.js';
import { useSession } from '../lib/session.jsx';
import { useApi } from '../lib/use-api.js';

export function EventPage() {
  const { id } = useParams();
  const { data, error } = useApi(`/events/${id}`);
  const { data: map, reload } = useApi(data ? `/events/${id}/seats` : null, { pollMs: 2000 });
  if (!data) return <Loading error={error} />;
  const { event } = data;
  const now = new Date();
  const started = new Date(event.startsAt) <= now;
  const lineOpensAt = new Date(event.saleStartsAt) - LIMITS.LINE_OPENS_MINUTES_BEFORE * 60_000;
  const lineIsOpen = event.waitingRoomEnabled && event.status === 'published' && lineOpensAt <= now && !started;
  const onSale = event.status === 'published' && new Date(event.saleStartsAt) <= now && !started;

  return (
    <div className="mx-auto max-w-5xl px-5 py-10">
      {event.status !== 'published' && <StatusTag status={event.status} />}
      <h1 className="mt-2 text-4xl tracking-tight sm:text-5xl">{event.title}</h1>
      <p className="mt-3 text-lg">{formatFull(event.startsAt)}<br />{event.venue}</p>
      {event.description && <p className="mt-5 max-w-prose whitespace-pre-line">{event.description}</p>}
      <section className="mt-10">
        <h2 className="text-2xl">{onSale ? 'Choose your seats' : 'Seats'}</h2>
        <p className="mb-6 mt-1 text-ink-soft">
          {saleText(event, onSale, started)} Up to {event.maxSeatsPerUser} per person.
        </p>
        {!map && <p role="status">Loading seats</p>}
        {map && map.seats.length === 0 && <p>This event has no seat map yet.</p>}
        {map && map.seats.length > 0 && (
          lineIsOpen ? (
            <WaitingRoom key={event.id} event={event} map={<SeatMap tiers={map.tiers} seats={map.seats} />}>
              {(pass, end) => <SeatPicker event={event} map={map} reload={reload} queuePass={pass} onPassEnded={end} />}
            </WaitingRoom>
          )
            : onSale ? <SeatPicker key={event.id} event={event} map={map} reload={reload} />
              : <SeatMap tiers={map.tiers} seats={map.seats} />
        )}
      </section>
    </div>
  );
}

function saleText(event, onSale, started) {
  if (event.status === 'cancelled') return 'This event was cancelled.';
  if (started) return 'Sales have ended.';
  if (onSale) return 'Sales are open.';
  const line = event.waitingRoomEnabled ? ` You can join the line ${LIMITS.LINE_OPENS_MINUTES_BEFORE} minutes before.` : '';
  return `Sales open ${formatShort(event.saleStartsAt)}.${line}`;
}

function SeatPicker({ event, map, reload, queuePass, onPassEnded }) {
  const { user } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  // Seats chosen before signing in come back through the login page.
  const [picked, setPicked] = useState(() => new Set(location.state?.seatIds));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const chosenSeats = map.seats.filter((s) => picked.has(s.id) && s.state === 'available');
  const chosen = new Set(chosenSeats.map((s) => s.id));
  const lost = picked.size - chosen.size;
  const priceOf = new Map(map.tiers.map((t) => [t.id, t.pricePaise]));
  const total = chosenSeats.reduce((sum, s) => sum + priceOf.get(s.tierId), 0);
  const isFull = chosen.size >= event.maxSeatsPerUser;

  const toggle = useCallback((seat) => {
    setError(null);
    setPicked((old) => {
      const next = new Set(old);
      if (next.delete(seat.id)) return next;
      if (seat.state !== 'available' || isFull) return old;
      return next.add(seat.id);
    });
  }, [isFull]);

  async function hold() {
    const seatIds = [...chosen].sort((a, b) => a - b);
    if (!user) {
      navigate('/login', { state: { from: location.pathname, seatIds } });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { order } = await apiOnce(`/events/${event.id}/holds`, { body: { seatIds }, queuePass });
      navigate(`/orders/${order.id}`);
    } catch (err) {
      if (err.code === 'QUEUE_PASS_REQUIRED') return onPassEnded?.();
      setError(err);
      // The map can be a moment old, so take the lost seats out of the choice now.
      const gone = err.code === 'SEATS_UNAVAILABLE' ? err.details.seatIds : [];
      setPicked((old) => new Set([...old].filter((id) => !gone.includes(id))));
      setBusy(false);
      reload();
    }
  }

  return (
    <>
      <SeatMap tiers={map.tiers} seats={map.seats} chosen={chosen} onToggle={toggle} />
      <div className="sticky bottom-0 mt-8 border-t-4 border-dotted border-white bg-ticket px-5 py-4">
        {error && <div className="mb-3 rounded-md bg-white"><ErrorNote error={error} /></div>}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <p className="grow" role="status">
            {chosen.size === 0 ? 'Tap a seat to choose it.' : (
              <><strong>{chosen.size} {chosen.size === 1 ? 'seat' : 'seats'}, {formatPaise(total)}</strong>{isFull && '. That is the most you can choose.'}</>
            )}
            {lost > 0 && !busy && ` ${lost} you chose ${lost === 1 ? 'was' : 'were'} just taken.`}
          </p>
          <button type="button" className="button" disabled={busy || chosen.size === 0} onClick={hold}>
            {user ? 'Hold seats for 8 minutes' : 'Sign in to hold seats'}
          </button>
        </div>
      </div>
    </>
  );
}

import { formatPaise } from '@eventsphere/shared';
import { Link } from 'react-router';
import { SeatMap } from '../components/SeatMap.jsx';
import { Loading } from '../components/ui.jsx';
import { dayAndMonth, formatDayTime, formatShort } from '../lib/dates.js';
import { useApi } from '../lib/use-api.js';

export function Home() {
  const { data, error } = useApi('/events');
  const next = data?.events[0];
  const { data: map } = useApi(next ? `/events/${next.id}/seats` : null);

  return (
    <>
      <section className="bg-ticket pb-12 pt-8 sm:pt-14">
        <div className="mx-auto grid max-w-5xl items-center gap-10 px-5 md:grid-cols-[5fr_6fr]">
          <div>
            <h1 className="text-5xl leading-[0.95] tracking-tight sm:text-7xl">Every seat sold once.</h1>
            <p className="mt-5 max-w-md text-lg">Pick your exact seat from a live map. If you get it, nobody else can.</p>
            <p className="mt-5"><Link to="/rush" className="font-semibold underline">Watch 1,000 buyers fight for 100 seats</Link></p>
          </div>
          {next && map && (
            <Link to={`/events/${next.id}`} className="block rounded-md bg-white p-5 hover:outline-2 hover:outline-ink">
              <p className="mb-3 text-lg"><strong>{next.title}</strong> is up next. See the seats.</p>
              <SeatMap tiers={map.tiers} seats={map.seats} plain />
            </Link>
          )}
        </div>
      </section>
      {!data ? <Loading error={error} /> : (
        <section className="mx-auto max-w-5xl px-5 py-12">
          <h2 className="mb-6 text-2xl">Upcoming events</h2>
          {data.events.length === 0 && <p>No events are on sale yet. Organizers can create the first one.</p>}
          <ul className="grid gap-4">
            {data.events.map((e) => <li key={e.id}><TicketRow event={e} /></li>)}
          </ul>
        </section>
      )}
    </>
  );
}

function TicketRow({ event }) {
  const { day, month } = dayAndMonth(event.startsAt);
  const onSale = new Date(event.saleStartsAt) <= new Date();
  return (
    <Link to={`/events/${event.id}`} className="group flex rounded-md bg-ticket-pale">
      <span className="flex w-24 shrink-0 flex-col items-center justify-center rounded-l-md bg-ticket py-5 sm:w-32">
        <span className="text-4xl font-bold leading-none">{day}</span>
        <span className="mt-1">{month}</span>
      </span>
      <span className="flex min-w-0 grow flex-wrap items-center gap-x-6 gap-y-2 border-l-4 border-dotted border-white px-5 py-4">
        <span className="min-w-0 grow">
          <span className="block text-xl font-semibold group-hover:underline">{event.title}</span>
          <span className="block text-ink-soft">{event.venue}, {formatDayTime(event.startsAt)}</span>
        </span>
        <span className="sm:text-right">
          <span className="block font-semibold">From {formatPaise(event.fromPaise)}</span>
          <span className="block text-ink-soft">{onSale ? 'On sale now' : `Sales open ${formatShort(event.saleStartsAt)}`}</span>
        </span>
      </span>
    </Link>
  );
}

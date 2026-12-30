import { Link } from 'react-router';
import { Loading, StatusTag } from '../components/ui.jsx';
import { formatFull } from '../lib/dates.js';
import { useApi } from '../lib/use-api.js';

export function OrganizerEvents() {
  const { data, error } = useApi('/events/mine');
  if (!data) return <Loading error={error} />;
  return (
    <div className="mx-auto max-w-5xl px-5 py-10">
      <div className="mb-8 flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-4xl tracking-tight">Your events</h1>
        <Link to="/organizer/events/new" className="button">Create event</Link>
      </div>
      {data.events.length === 0 && <p>You have no events yet. Create one, add its seats, then publish it.</p>}
      <ul className="divide-y divide-ink/20">
        {data.events.map((e) => (
          <li key={e.id}>
            <Link to={`/organizer/events/${e.id}`} className="group flex flex-wrap items-center gap-x-6 gap-y-1 py-4">
              <span className="grow">
                <span className="block text-xl font-semibold group-hover:underline">{e.title}</span>
                <span className="text-ink-soft">{formatFull(e.startsAt)}</span>
              </span>
              <span>{e.seatCount} seats</span>
              <StatusTag status={e.status} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

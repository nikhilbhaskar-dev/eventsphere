import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Dashboard } from '../components/Dashboard.jsx';
import { EventForm } from '../components/EventForm.jsx';
import { SeatMap } from '../components/SeatMap.jsx';
import { SeatMapForm } from '../components/SeatMapForm.jsx';
import { StaffForm } from '../components/StaffForm.jsx';
import { ErrorNote, Loading, StatusTag } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatFull } from '../lib/dates.js';
import { useApi } from '../lib/use-api.js';

export function NewEvent() {
  const navigate = useNavigate();
  return (
    <div className="mx-auto max-w-2xl px-5 py-10">
      <h1 className="mb-8 text-4xl tracking-tight">Create event</h1>
      <EventForm
        submitLabel="Save and add seats"
        onSubmit={async (body) => {
          const { event } = await api('/events', { method: 'POST', body });
          navigate(`/organizer/events/${event.id}`);
        }}
      />
    </div>
  );
}

export function ManageEvent() {
  const { id } = useParams();
  const { data, error, reload } = useApi(`/events/${id}`);
  const isLive = data?.event.status === 'published';
  const { data: map, reload: reloadMap } = useApi(`/events/${id}/seats`, { pollMs: isLive ? 5000 : undefined });
  const [actionError, setActionError] = useState(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  if (!data || !map) return <Loading error={error} />;
  const { event } = data;
  const isDraft = event.status === 'draft';

  async function act(action) {
    setActionError(null);
    try {
      await api(`/events/${id}/${action}`, { method: 'POST' });
      setConfirmingCancel(false);
      reload();
    } catch (err) {
      setActionError(err);
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-5 py-10">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <StatusTag status={event.status} />
          <h1 className="mt-2 text-4xl tracking-tight">{event.title}</h1>
          <p className="mt-2 text-ink-soft">{formatFull(event.startsAt)}, {event.venue}</p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link to={`/events/${id}`} className="button-quiet">View event page</Link>
          {isDraft && (
            <button type="button" className="button" disabled={map.seats.length === 0} onClick={() => act('publish')}>
              Publish
            </button>
          )}
        </div>
      </div>
      {isDraft && (
        <p className="mt-4 max-w-prose">
          {map.seats.length === 0 ? 'Add a seat map, then you can publish.' : 'Ready to publish. Details, prices and seats lock when you do.'}
        </p>
      )}
      <div className="mt-4"><ErrorNote error={actionError} /></div>

      {!isDraft && (
        <section className="mt-10">
          <h2 className="mb-5 text-2xl">Sales</h2>
          <Dashboard eventId={id} hasWaitingRoom={event.waitingRoomEnabled} />
        </section>
      )}
      <section className="mt-10">
        <h2 className="mb-5 text-2xl">Seat map</h2>
        {isDraft
          ? <SeatMapForm key={map.tiers.map((t) => t.id).join()} eventId={id} saved={map} onSaved={() => { reloadMap(); reload(); }} />
          : <SeatMap tiers={map.tiers} seats={map.seats} />}
      </section>
      {isDraft && (
        <section className="mt-12 max-w-2xl">
          <h2 className="mb-5 text-2xl">Details</h2>
          <EventForm
            event={event}
            submitLabel="Save details"
            onSubmit={async (body) => {
              await api(`/events/${id}`, { method: 'PATCH', body });
              reload();
            }}
          />
        </section>
      )}
      <section className="mt-12 max-w-2xl">
        <h2 className="mb-2 text-2xl">Gate staff</h2>
        <StaffForm eventId={id} />
      </section>
      {event.status !== 'cancelled' && (
        <section className="mt-12 border-t border-ink/20 pt-6">
          {confirmingCancel ? (
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-semibold">Cancel this event and refund every order? This cannot be undone.</p>
              <button type="button" className="button" onClick={() => act('cancel')}>Cancel event</button>
              <button type="button" className="button-quiet" onClick={() => setConfirmingCancel(false)}>Keep event</button>
            </div>
          ) : (
            <button type="button" className="cursor-pointer py-2 text-alert underline" onClick={() => setConfirmingCancel(true)}>
              Cancel event
            </button>
          )}
        </section>
      )}
    </div>
  );
}

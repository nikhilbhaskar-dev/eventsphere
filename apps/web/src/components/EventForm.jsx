import { LIMITS } from '@eventsphere/shared';
import { useState } from 'react';
import { fromInputValue, toInputValue } from '../lib/dates.js';
import { ErrorNote, Field } from './ui.jsx';

export function EventForm({ event, submitLabel, onSubmit }) {
  const [error, setError] = useState(null);
  const [state, setState] = useState('idle');
  const fields = error?.fields ?? {};

  async function submit(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget));
    setState('saving');
    setError(null);
    try {
      await onSubmit({
        ...f,
        startsAt: fromInputValue(f.startsAt),
        saleStartsAt: fromInputValue(f.saleStartsAt),
        maxSeatsPerUser: Number(f.maxSeatsPerUser),
        waitingRoomEnabled: f.waitingRoomEnabled === 'on',
      });
      setState('saved');
    } catch (err) {
      setError(err);
      setState('idle');
    }
  }

  return (
    <form onSubmit={submit} onChange={() => setState('idle')} className="grid gap-5 sm:grid-cols-2" noValidate>
      <div className="sm:col-span-2 empty:hidden"><ErrorNote error={error} /></div>
      <Field className="sm:col-span-2" label="Title" name="title" defaultValue={event?.title} error={fields.title} />
      <Field className="sm:col-span-2" label="Venue" name="venue" defaultValue={event?.venue} error={fields.venue} />
      <Field className="sm:col-span-2" as="textarea" rows="4" label="Description" name="description" defaultValue={event?.description} error={fields.description} />
      <Field label="Event starts" name="startsAt" type="datetime-local" error={fields.startsAt} defaultValue={event && toInputValue(event.startsAt)} />
      <Field label="Sales open" name="saleStartsAt" type="datetime-local" error={fields.saleStartsAt} defaultValue={event && toInputValue(event.saleStartsAt)} />
      <Field
        label="Seats per person" name="maxSeatsPerUser" type="number" min="1" max={LIMITS.MAX_SEATS_PER_USER}
        defaultValue={event?.maxSeatsPerUser ?? LIMITS.DEFAULT_SEATS_PER_USER} error={fields.maxSeatsPerUser}
      />
      <label className="flex min-h-11 items-start gap-3 sm:col-span-2">
        <input type="checkbox" name="waitingRoomEnabled" defaultChecked={event?.waitingRoomEnabled} className="mt-1 size-5 accent-ink" />
        <span><strong className="block font-semibold">Use a waiting room</strong> For events that many people want at once. Buyers join one line and enter in small groups.</span>
      </label>
      <div className="flex items-center gap-4 sm:col-span-2">
        <button className="button" disabled={state === 'saving'}>{submitLabel}</button>
        {state === 'saved' && <p role="status">Details saved</p>}
      </div>
    </form>
  );
}

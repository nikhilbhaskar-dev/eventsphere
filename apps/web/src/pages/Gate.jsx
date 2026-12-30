import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { ErrorNote, Field, Loading } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { formatClock, formatFull } from '../lib/dates.js';
import { useApi } from '../lib/use-api.js';
import { useQrCamera } from '../lib/use-qr-camera.js';

export function GateEvents() {
  const { data, error } = useApi('/gate/events');
  if (!data) return <Loading error={error} />;
  return (
    <div className="mx-auto max-w-5xl px-5 py-10">
      <h1 className="mb-6 text-4xl tracking-tight">Check in</h1>
      {data.events.length === 0 && <p>You have no events to check tickets for. The organizer has to add you as gate staff.</p>}
      <ul className="divide-y divide-ink/20">
        {data.events.map((e) => (
          <li key={e.id}>
            <Link to={`/gate/${e.id}`} className="group flex flex-wrap items-center gap-x-6 gap-y-1 py-4">
              <span className="grow">
                <span className="block text-xl font-semibold group-hover:underline">{e.title}</span>
                <span className="text-ink-soft">{formatFull(e.startsAt)}, {e.venue}</span>
              </span>
              <span>{e.checkedInCount} of {e.ticketCount} in</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** What the person at the gate must do, in as few words as possible. */
function describe(error) {
  const { seat, name, checkedInAt } = error.details ?? {};
  switch (error.code) {
    case 'ALREADY_CHECKED_IN': return { title: 'Already used', lines: [`Let in at ${formatClock(checkedInAt)}`, seat, name] };
    case 'TICKET_VOID': return { title: 'Cancelled ticket', lines: ['This order was refunded', seat] };
    case 'WRONG_EVENT': return { title: 'Different event', lines: ['EventSphere made this ticket, but not for this event'] };
    case 'NOT_A_TICKET': return { title: 'Not a ticket', lines: ['EventSphere did not make this code'] };
    default: return null;
  }
}

function Result({ result, onNext }) {
  const refused = result.error && describe(result.error);
  if (result.error && !refused) {
    return (
      <div className="grid justify-items-start gap-4">
        <ErrorNote error={result.error} />
        <p>We do not know if this ticket was let in. Scan it again. If it then says it was used a few seconds ago, let the person in.</p>
        <button type="button" className="button" autoFocus onClick={onNext}>Scan again</button>
      </div>
    );
  }
  const { title, lines } = refused ?? { title: 'Let in', lines: [result.ticket.seat, result.ticket.name] };
  return (
    <div role="status" className={`grid min-h-96 content-center justify-items-center gap-2 rounded-md p-6 text-center text-white ${refused ? 'bg-alert' : 'bg-ink'}`}>
      <p className="text-5xl font-bold">{title}</p>
      {lines.filter(Boolean).map((line) => <p key={line} className="text-xl">{line}</p>)}
      <button type="button" className="mt-6 min-h-12 cursor-pointer rounded-md bg-white px-6 font-semibold text-ink focus-visible:outline-white" autoFocus onClick={onNext}>
        Scan next ticket
      </button>
    </div>
  );
}

export function Gate() {
  const { id } = useParams();
  const { data, error, reload } = useApi('/gate/events', { pollMs: 15_000 });
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);

  async function check(code) {
    setChecking(true);
    try {
      const { ticket } = await api(`/events/${id}/check-ins`, { method: 'POST', body: { code } });
      setResult({ ticket });
    } catch (err) {
      setResult({ error: err });
    }
    setChecking(false);
    reload();
  }
  const { videoRef, problem } = useQrCamera({ active: Boolean(data) && !result && !checking, onCode: check });

  if (!data) return <Loading error={error} />;
  const event = data.events.find((e) => e.id === id);
  if (!event) return <Loading error={{ message: 'You cannot check tickets for this event.' }} />;

  function submit(e) {
    e.preventDefault();
    const code = new FormData(e.currentTarget).get('code').trim();
    if (code) check(code);
  }
  return (
    <div className="mx-auto max-w-lg px-5 py-8">
      <h1 className="text-3xl tracking-tight">{event.title}</h1>
      <p className="mb-6 mt-1 text-ink-soft">{event.checkedInCount} of {event.ticketCount} in</p>
      {result && <Result result={result} onNext={() => setResult(null)} />}
      {!result && (
        <>
          {problem
            ? <p role="alert" className="rounded-md border border-alert px-4 py-3 text-alert">{problem}</p>
            : <video ref={videoRef} muted playsInline className="aspect-square w-full rounded-md bg-ink object-cover" aria-label="Camera view" />}
          <p role="status" className="my-3 text-ink-soft">{checking ? 'Checking the ticket' : !problem && 'Point the camera at a ticket.'}</p>
          <form onSubmit={submit} className="flex items-end gap-3">
            <Field label="Or type the code" name="code" autoComplete="off" spellCheck={false} maxLength={200} className="grow" />
            <button className="button" disabled={checking}>Check</button>
          </form>
        </>
      )}
    </div>
  );
}

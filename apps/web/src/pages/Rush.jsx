import { formatPaise } from '@eventsphere/shared';
import { useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { SeatMap } from '../components/SeatMap.jsx';
import { ErrorNote, Loading } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { useApi } from '../lib/use-api.js';

function StartButton({ label }) {
  const navigate = useNavigate();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    setError(null);
    try {
      const { id } = await api('/demo/runs', { method: 'POST' });
      navigate(`/rush/${id}`);
    } catch (err) {
      setError(err);
    }
    setBusy(false);
  }
  return (
    <div className="grid justify-items-start gap-4">
      <button type="button" className="button" disabled={busy} onClick={start}>{label}</button>
      <ErrorNote error={error} />
    </div>
  );
}

export function Rush() {
  return (
    <div className="mx-auto max-w-5xl px-5 py-10">
      <h1 className="text-5xl tracking-tight sm:text-6xl">A crowd wants 100 seats</h1>
      <p className="mb-8 mt-5 max-w-prose text-lg">
        Start a rush and watch simulated buyers fight for the same seats. They click twice, pay late and change their minds. At the end, the database is checked: was any seat sold twice?
      </p>
      <StartButton label="Start the rush" />
      <p className="mt-8 max-w-prose text-ink-soft">
        The buyers run inside our server and use the same booking and payment code as real ones. The payments are pretend. This tests correctness, not speed.
      </p>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex justify-between gap-4 border-b border-ink/20 py-2">
      <dt>{label}</dt>
      <dd className="font-semibold tabular-nums">{value.toLocaleString('en-IN')}</dd>
    </div>
  );
}

function Verdict({ result }) {
  return (
    <section role="status" className={`mb-8 rounded-md p-6 text-white ${result.passed ? 'bg-ink' : 'bg-alert'}`}>
      <h2 className="text-4xl">{result.passed ? 'No seat was sold twice.' : 'The check failed.'}</h2>
      <p className="mt-3 max-w-prose">
        {result.passed
          ? `${result.seatsSold} of ${result.seats} seats sold in ${result.confirmedOrders} orders. The ${formatPaise(result.keptPaise)} we kept matches those orders exactly, and ${result.paymentsRefunded} other ${result.paymentsRefunded === 1 ? 'payment was' : 'payments were'} refunded.`
          : `Seats sold twice: ${result.seatsSoldTwice}. Payments not returned: ${result.paymentsLost}. Buyers who lost a seat they held: ${result.holdsBroken}. Seats, sales and money should agree and do not.`}
      </p>
    </section>
  );
}

export function RushRun() {
  const { id } = useParams();
  const [isOver, setIsOver] = useState(false);
  const { data, error } = useApi(`/demo/runs/${id}`, { pollMs: isOver ? undefined : 600 });
  if (!data) return <Loading error={error} />;
  const { run, map } = data;
  const { counters: c } = run;
  const isRunning = run.status === 'running';
  if (!isRunning && !isOver) setIsOver(true);

  return (
    <div className="mx-auto max-w-5xl px-5 py-10">
      <h1 className="mb-6 text-4xl tracking-tight">{c.buyers ? `${c.buyers.toLocaleString('en-IN')} buyers, 100 seats` : 'A crowd wants 100 seats'}</h1>
      {run.result && <Verdict result={run.result} />}
      {run.status === 'failed' && <p role="alert" className="mb-8 rounded-md border border-alert px-4 py-3 text-alert">This run stopped before it finished, so there is no result.</p>}
      <div className="grid gap-10 md:grid-cols-[3fr_2fr]">
        <div>
          {map?.seats.length > 0 ? <SeatMap tiers={map.tiers} seats={map.seats} /> : <p role="status">Preparing the hall</p>}
        </div>
        <dl className="self-start">
          <Row label="Buyers arrived" value={c.arrived ?? 0} />
          <Row label="Tries to hold seats" value={c.attempts ?? 0} />
          <Row label="Refused, seat already taken" value={c.refused ?? 0} />
          <Row label="Holds given" value={c.held ?? 0} />
          <Row label="Orders confirmed" value={c.confirmed ?? 0} />
          <Row label="Repeated payment reports ignored" value={c.repeatedReports ?? 0} />
          <Row label="Paid after giving up, refunded" value={c.latePayments ?? 0} />
          <Row label="Left without seats" value={c.leftWithout ?? 0} />
          {c.busy > 0 && <Row label="Told to try again, too busy" value={c.busy} />}
          {c.errors > 0 && <Row label="Unexpected errors" value={c.errors} />}
        </dl>
      </div>
      {!isRunning && <div className="mt-10"><StartButton label="Run it again" /></div>}
    </div>
  );
}

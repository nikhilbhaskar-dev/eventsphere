import { formatClock } from '../lib/dates.js';
import { useApi } from '../lib/use-api.js';

/** The QR codes of a confirmed order. They appear a moment after the payment. */
export function Tickets({ orderId }) {
  const { data } = useApi(`/orders/${orderId}/tickets`, { pollMs: 3000 });
  const count = data?.tickets.length ?? 0;
  if (count === 0) {
    return <p role="status" className="mt-6 text-ink-soft">Your tickets are being made. They will appear here and in your email.</p>;
  }
  return (
    <section className="mt-8" aria-labelledby="tickets">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="tickets" className="text-2xl">Your tickets</h2>
        <a href={`/api/v1/orders/${orderId}/tickets.pdf`} className="button-quiet">Download PDF</a>
      </div>
      <ul className="grid gap-4 sm:grid-cols-2">
        {data.tickets.map((t) => (
          <li key={t.id} className="rounded-md bg-ticket p-4">
            <img
              src={`data:image/svg+xml,${encodeURIComponent(t.qrSvg)}`}
              alt={`QR code for ${t.seat}`}
              className={`aspect-square w-full rounded bg-white ${t.checkedInAt ? 'opacity-30' : ''}`}
            />
            <p className="mt-3 text-lg font-semibold">{t.seat}</p>
            <p className="text-sm">{t.checkedInAt ? `Used at ${formatClock(t.checkedInAt)}` : 'Show this at the gate. It works once.'}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

import { formatPaise } from '@eventsphere/shared';
import { useApi } from '../lib/use-api.js';
import { Loading } from './ui.jsx';

function Figure({ label, value, note }) {
  return (
    <div>
      <dt className="text-ink-soft">{label}</dt>
      <dd className="text-3xl font-bold tabular-nums">{value}</dd>
      {note && <dd className="text-sm text-ink-soft">{note}</dd>}
    </div>
  );
}

export function Dashboard({ eventId, hasWaitingRoom }) {
  const { data, error } = useApi(`/events/${eventId}/dashboard`, { pollMs: 5000 });
  if (!data) return <Loading error={error} />;
  const { seats, refunds, tickets, tiers, waitingRoom } = data;
  return (
    <>
      <dl className={`grid grid-cols-2 gap-6 sm:grid-cols-3 ${hasWaitingRoom ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}>
        <Figure label="Revenue" value={formatPaise(data.revenuePaise)} note={`${data.orderCount} ${data.orderCount === 1 ? 'order' : 'orders'}`} />
        <Figure label="Seats sold" value={seats.sold} note={`of ${seats.total}, ${seats.held} held now`} />
        <Figure label="Checked in" value={tickets.checkedIn} note={`of ${tickets.total} issued`} />
        <Figure
          label="Refunded" value={formatPaise(refunds.donePaise)}
          note={refunds.pendingPaise > 0 ? `${formatPaise(refunds.pendingPaise)} on its way` : undefined}
        />
        {hasWaitingRoom && (
          <Figure
            label="Waiting in line" value={waitingRoom ? waitingRoom.waiting : 'Unknown'}
            note={waitingRoom ? `${waitingRoom.choosing} choosing seats` : 'The line is paused'}
          />
        )}
      </dl>
      {refunds.failedPaise > 0 && (
        <p role="alert" className="mt-6 rounded-md border border-alert px-4 py-3 text-alert">
          {formatPaise(refunds.failedPaise)} of refunds were rejected by the payment provider and need a manual retry.
        </p>
      )}
      <div className="mt-8 overflow-x-auto">
        <table className="w-full text-left tabular-nums">
          <thead>
            <tr className="border-b border-ink/40">
              <th scope="col" className="py-2 pr-4 font-semibold">Price tier</th>
              {['Price', 'Sold', 'Held', 'Left', 'Revenue'].map((h) => <th key={h} scope="col" className="py-2 pl-4 text-right font-semibold">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {tiers.map((t) => (
              <tr key={t.id} className="border-b border-ink/20">
                <th scope="row" className="py-2 pr-4 font-normal">{t.name}</th>
                {[formatPaise(t.pricePaise), t.sold, t.held, t.seats - t.sold - t.held, formatPaise(t.revenuePaise)].map((value, i) => (
                  <td key={i} className="py-2 pl-4 text-right">{value}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

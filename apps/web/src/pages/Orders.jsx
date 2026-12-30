import { formatPaise, LIMITS } from '@eventsphere/shared';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { Countdown } from '../components/Countdown.jsx';
import { Tickets } from '../components/Tickets.jsx';
import { ErrorNote, Loading, StatusTag } from '../components/ui.jsx';
import { api, apiOnce } from '../lib/api.js';
import { formatFull } from '../lib/dates.js';
import { payWithRazorpay } from '../lib/razorpay.js';
import { useSession } from '../lib/session.jsx';
import { useApi } from '../lib/use-api.js';

export function Orders() {
  const { data, error } = useApi('/orders');
  if (!data) return <Loading error={error} />;
  return (
    <div className="mx-auto max-w-5xl px-5 py-10">
      <h1 className="mb-6 text-4xl tracking-tight">Your orders</h1>
      {data.orders.length === 0 && (
        <p>You have no orders yet. <Link to="/" className="font-semibold underline">Find an event</Link></p>
      )}
      <ul className="divide-y divide-ink/20">
        {data.orders.map((o) => (
          <li key={o.id}>
            <Link to={`/orders/${o.id}`} className="group flex flex-wrap items-center gap-x-6 gap-y-1 py-4">
              <span className="grow">
                <span className="block text-xl font-semibold group-hover:underline">{o.event.title}</span>
                <span className="text-ink-soft">{formatFull(o.event.startsAt)}</span>
              </span>
              <span>{o.seats.length} {o.seats.length === 1 ? 'seat' : 'seats'}, {formatPaise(o.totalPaise)}</span>
              <StatusTag status={o.status} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

const NOT_CHARGED = {
  released_by_buyer: 'You released these seats. You have not been charged.',
  event_cancelled: 'The organizer cancelled this event. You have not been charged.',
};
const REFUND_REASON = {
  cancelled_by_buyer: 'You cancelled this order.',
  event_cancelled: 'The organizer cancelled this event.',
  seats_taken: 'Your payment arrived after the hold ended, and someone else had taken a seat.',
  seat_limit: 'Your payment arrived after the hold ended, and you already had the most seats allowed.',
  event_closed: 'Your payment arrived after sales had closed.',
  released: 'You released these seats before the payment arrived.',
};

/** What happened, and what happens to the money. */
function statusText(order) {
  const why = REFUND_REASON[order.closedReason] ?? '';
  switch (order.status) {
    case 'confirmed': return 'These seats are yours.';
    case 'expired': return 'The 8 minutes ran out, so these seats went back on sale. If you did pay, this page will update: you will get the seats if they are still free, or a full refund.';
    case 'released': return NOT_CHARGED[order.closedReason];
    case 'refund_pending': return `${why} Your full refund is on its way.`;
    case 'refunded': return `${why} The full amount has been refunded. Your bank may take a few days to show it.`;
    case 'refund_failed': return `${why} The refund did not go through yet. We need to look at it, and you do not have to do anything.`;
    default: return null;
  }
}

export function OrderPage() {
  const { id } = useParams();
  const { user } = useSession();
  // Payments and refunds can finish without the browser, so keep checking.
  const { data, error, reload } = useApi(`/orders/${id}`, { pollMs: 3000 });
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [testCheckout, setTestCheckout] = useState(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  if (!data) return <Loading error={error} />;
  const { order } = data;
  const isOpen = order.status === 'held' || order.status === 'payment_pending';

  async function run(action) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (err) {
      setActionError(err);
    }
    setBusy(false);
    reload();
  }

  async function verify(paid) {
    setTestCheckout(null);
    setCheckingPayment(true);
    await api(`/orders/${id}/verify-payment`, { method: 'POST', body: paid });
  }
  const pay = () => run(async () => {
    const { checkout } = await apiOnce(`/orders/${id}/checkout`);
    if (checkout.provider === 'fake') {
      setTestCheckout(checkout);
      return;
    }
    const paid = await payWithRazorpay({ checkout, secondsLeft: order.secondsLeft, title: order.event.title, user });
    if (paid) await verify(paid);
  });
  const payTest = () => run(async () => {
    await verify(await api('/fake-payments', { method: 'POST', body: { orderId: id } }));
  });
  const release = () => run(() => api(`/orders/${id}/release`, { method: 'POST' }));
  const cancel = () => run(async () => {
    await apiOnce(`/orders/${id}/cancel`);
    setConfirmingCancel(false);
  });

  return (
    <div className="mx-auto max-w-2xl px-5 py-10">
      <StatusTag status={order.status} />
      <h1 className="mt-2 text-4xl tracking-tight">{order.event.title}</h1>
      <p className="mt-2 text-ink-soft">{formatFull(order.event.startsAt)}, {order.event.venue}</p>
      {isOpen
        ? <Countdown key={order.holdExpiresAt} label="Yours for" seconds={order.secondsLeft} onEnd={reload} />
        : <p className="mt-6" role="status">{statusText(order)}</p>}
      <ul className="mt-8 divide-y divide-ink/20 border-y border-ink/20">
        {order.seats.map((s) => (
          <li key={s.id} className="flex justify-between gap-4 py-3">
            <span>{s.section}, row {s.rowLabel}, seat {s.seatNumber}</span>
            <span>{formatPaise(s.pricePaise)}</span>
          </li>
        ))}
      </ul>
      <p className="flex justify-between gap-4 py-3 text-lg font-bold">
        <span>Total</span><span>{formatPaise(order.totalPaise)}</span>
      </p>
      <div className="mt-4 grid gap-4 empty:hidden"><ErrorNote error={actionError} /></div>

      {isOpen && testCheckout && (
        <section className="mt-6 rounded-md border-2 border-dashed border-ink p-5">
          <h2 className="text-xl">Test payment</h2>
          <p className="mb-4 mt-1">No real money is used.</p>
          <div className="flex flex-wrap gap-3">
            <button type="button" className="button" disabled={busy} onClick={payTest}>Pay {formatPaise(testCheckout.amountPaise)} in test mode</button>
            <button type="button" className="button-quiet" disabled={busy} onClick={() => setTestCheckout(null)}>Close</button>
          </div>
        </section>
      )}
      {isOpen && checkingPayment && !busy && !actionError && <p role="status" className="mt-6">Checking your payment. This page updates by itself.</p>}
      {isOpen && !testCheckout && (
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" className="button" disabled={busy} onClick={pay}>Pay {formatPaise(order.totalPaise)}</button>
          <button type="button" className="button-quiet" disabled={busy} onClick={release}>Release seats</button>
        </div>
      )}
      {order.status === 'confirmed' && <Tickets orderId={order.id} />}
      {order.canCancel && (confirmingCancel ? (
        <div className="mt-8 flex flex-wrap items-center gap-3">
          <p className="font-semibold">Cancel the whole order for a full refund?</p>
          <button type="button" className="button" disabled={busy} onClick={cancel}>Cancel order</button>
          <button type="button" className="button-quiet" disabled={busy} onClick={() => setConfirmingCancel(false)}>Keep order</button>
        </div>
      ) : (
        <div className="mt-8">
          <button type="button" className="cursor-pointer py-2 text-alert underline" onClick={() => setConfirmingCancel(true)}>Cancel order</button>
          <p className="text-sm text-ink-soft">Full refund until {LIMITS.CANCEL_HOURS_BEFORE} hours before the event.</p>
        </div>
      ))}
      {!isOpen && (
        <p className="mt-8"><Link to={`/events/${order.event.id}`} className="font-semibold underline">Back to the event</Link></p>
      )}
    </div>
  );
}

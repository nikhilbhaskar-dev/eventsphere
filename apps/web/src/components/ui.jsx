import { useEffect, useId, useState } from 'react';

export function Field({ label, error, hint, as: Tag = 'input', className = '', children, ...props }) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block font-semibold">{label}</label>
      <Tag
        id={id}
        className="input"
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        {...props}
      >
        {children}
      </Tag>
      {note && (
        <p id={`${id}-note`} className={`mt-1 text-sm ${error ? 'text-alert' : 'text-ink-soft'}`}>{note}</p>
      )}
    </div>
  );
}

export function ErrorNote({ error }) {
  if (!error) return null;
  return <p role="alert" className="rounded-md border border-alert px-4 py-3 text-alert">{error.message}</p>;
}

const SLOW_MS = 4000;

function Waiting() {
  const [isSlow, setIsSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setIsSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <p role="status" className="max-w-prose text-ink-soft">
      {isSlow ? 'Waking up the server. It sleeps when nobody visits, and needs about a minute to start. This page will load by itself.' : 'Loading'}
    </p>
  );
}

/** Shows the loading or error state of useApi until there is data. */
export function Loading({ error }) {
  return (
    <div className="mx-auto max-w-5xl px-5 py-12">
      {error ? <ErrorNote error={error} /> : <Waiting />}
    </div>
  );
}

const STATUS_STYLE = {
  draft: 'border border-ink/40',
  published: 'bg-ink text-white',
  cancelled: 'border border-alert text-alert',
  held: 'bg-ticket',
  payment_pending: 'bg-ticket',
  confirmed: 'bg-ink text-white',
};
const STATUS_TEXT = {
  draft: 'Draft',
  published: 'Published',
  cancelled: 'Cancelled',
  held: 'Seats held',
  payment_pending: 'Waiting for payment',
  confirmed: 'Confirmed',
  expired: 'Expired',
  released: 'Released',
  refund_pending: 'Refund on its way',
  refunded: 'Refunded',
  refund_failed: 'Refund delayed',
};

export function StatusTag({ status }) {
  return <span className={`rounded px-2 py-0.5 text-sm font-semibold ${STATUS_STYLE[status] ?? 'border border-ink/40'}`}>{STATUS_TEXT[status]}</span>;
}

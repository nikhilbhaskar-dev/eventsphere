import { useState } from 'react';
import { api } from '../lib/api.js';
import { useApi } from '../lib/use-api.js';
import { ErrorNote, Field } from './ui.jsx';

export function StaffForm({ eventId }) {
  const { data, reload } = useApi(`/events/${eventId}/staff`);
  const [error, setError] = useState(null);

  async function run(path, options, form) {
    setError(null);
    try {
      await api(`/events/${eventId}/staff${path}`, options);
      form?.reset();
      reload();
    } catch (err) {
      setError(err);
    }
  }
  function add(e) {
    e.preventDefault();
    const form = e.currentTarget;
    run('', { method: 'POST', body: { email: form.email.value } }, form);
  }

  return (
    <div className="grid gap-4">
      <p className="text-ink-soft">They can check tickets at this event only. They need an account first.</p>
      <ErrorNote error={error?.fields.email ? null : error} />
      <ul>
        {data?.staff.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-x-4">
            <span className="grow">{m.name}, {m.email}</span>
            <button type="button" className="min-h-11 cursor-pointer underline" onClick={() => run(`/${m.id}`, { method: 'DELETE' })}>
              Remove {m.name}
            </button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-wrap items-start gap-3" noValidate>
        <Field className="min-w-60 grow" label="Email" name="email" type="email" error={error?.fields.email} />
        <button className="button mt-7">Add staff</button>
      </form>
    </div>
  );
}

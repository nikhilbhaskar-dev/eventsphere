import { useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { ErrorNote, Field } from '../components/ui.jsx';
import { api } from '../lib/api.js';
import { useSession } from '../lib/session.jsx';

export function AuthPage({ mode }) {
  const isSignup = mode === 'signup';
  const { user, setUser } = useSession();
  const { state } = useLocation();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  // Also runs right after a successful sign-in.
  if (user) return <Navigate to={state?.from ?? (user.role === 'organizer' ? '/organizer' : '/')} state={state} replace />;

  async function submit(e) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    setError(null);
    try {
      setUser((await api(`/auth/${mode}`, { method: 'POST', body })).user);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }
  const fields = error?.fields ?? {};

  return (
    <div className="mx-auto max-w-md px-5 py-12">
      <h1 className="mb-8 text-4xl tracking-tight">{isSignup ? 'Create account' : 'Sign in'}</h1>
      <form onSubmit={submit} className="grid gap-5" noValidate>
        <ErrorNote error={error} />
        {isSignup && <Field label="Name" name="name" autoComplete="name" error={fields.name} />}
        <Field label="Email" name="email" type="email" autoComplete="email" error={fields.email} />
        <Field
          label="Password" name="password" type="password" error={fields.password}
          autoComplete={isSignup ? 'new-password' : 'current-password'}
          hint={isSignup ? 'At least 10 characters' : undefined}
        />
        {isSignup && (
          <fieldset>
            <legend className="mb-1 font-semibold">What will you do here?</legend>
            <label className="flex min-h-11 items-center gap-3">
              <input type="radio" name="role" value="attendee" defaultChecked className="size-5 accent-ink" /> Book seats
            </label>
            <label className="flex min-h-11 items-center gap-3">
              <input type="radio" name="role" value="organizer" className="size-5 accent-ink" /> Organize events
            </label>
          </fieldset>
        )}
        <button className="button" disabled={busy}>{isSignup ? 'Create account' : 'Sign in'}</button>
      </form>
      <p className="mt-6">
        {isSignup ? 'Already have an account? ' : 'New here? '}
        <Link className="font-semibold underline" to={isSignup ? '/login' : '/signup'} state={state}>
          {isSignup ? 'Sign in' : 'Create account'}
        </Link>
      </p>
    </div>
  );
}

import { countSeats, layoutSeats, LIMITS, rupeesToPaise } from '@eventsphere/shared';
import { useState } from 'react';
import { api } from '../lib/api.js';
import { SeatMap } from './SeatMap.jsx';
import { ErrorNote, Field } from './ui.jsx';

/** Rebuilds the form's rows from saved seats. */
function toForm({ tiers, seats }) {
  if (tiers.length === 0) {
    return {
      tiers: [{ key: 1, name: 'Standard', rupees: '500' }],
      sections: [{ key: 2, name: 'Main', tierKey: 1, rows: 8, seatsPerRow: 12 }],
    };
  }
  const tierRows = tiers.map((t, i) => ({ key: i + 1, id: t.id, name: t.name, rupees: String(t.pricePaise / 100) }));
  const sections = new Map();
  for (const s of seats) {
    const section = sections.get(s.section) ?? {
      key: 1000 + sections.size,
      name: s.section,
      tierKey: tierRows.find((t) => t.id === s.tierId).key,
      rowLabels: new Set(),
      seatsPerRow: 0,
    };
    section.rowLabels.add(s.rowLabel);
    section.seatsPerRow = Math.max(section.seatsPerRow, s.seatNumber);
    sections.set(s.section, section);
  }
  return {
    tiers: tierRows,
    sections: [...sections.values()].map(({ rowLabels, ...s }) => ({ ...s, rows: rowLabels.size })),
  };
}

const clamp = (value, max) => Math.min(Math.max(Math.trunc(Number(value)) || 0, 0), max);

export function SeatMapForm({ eventId, saved, onSaved }) {
  const [form, setForm] = useState(() => toForm(saved));
  const [nextKey, setNextKey] = useState(5000);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const fields = error?.fields ?? {};

  const change = (list, key, patch) =>
    setForm((f) => ({ ...f, [list]: f[list].map((item) => (item.key === key ? { ...item, ...patch } : item)) }));
  const remove = (list, key) => setForm((f) => ({ ...f, [list]: f[list].filter((item) => item.key !== key) }));
  const add = (list, item) => {
    setForm((f) => ({ ...f, [list]: [...f[list], { ...item, key: nextKey }] }));
    setNextKey((k) => k + 1);
  };

  const total = countSeats(form.sections);
  const tooMany = total > LIMITS.MAX_SEATS_PER_EVENT;
  const preview = tooMany ? [] : layoutSeats(form.sections.map((s) => ({ ...s, tier: s.tierKey })));

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const nameOf = new Map(form.tiers.map((t) => [t.key, t.name.trim()]));
      await api(`/events/${eventId}/seat-map`, {
        method: 'PUT',
        body: {
          // An unreadable price becomes 0, which the server rejects next to the right field.
          tiers: form.tiers.map((t) => ({ name: t.name, pricePaise: rupeesToPaise(t.rupees) ?? 0 })),
          sections: form.sections.map((s) => ({
            name: s.name, tier: nameOf.get(s.tierKey) ?? '', rows: s.rows, seatsPerRow: s.seatsPerRow,
          })),
        },
      });
      onSaved();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="grid gap-8" noValidate>
      <ErrorNote error={error} />
      <fieldset className="grid gap-3">
        <legend className="mb-3 text-lg font-semibold">Price tiers</legend>
        {form.tiers.map((t, i) => (
          <div key={t.key} className="flex flex-wrap items-start gap-3">
            <Field className="w-44" label="Tier name" value={t.name} error={fields[`tiers.${i}.name`]} onChange={(e) => change('tiers', t.key, { name: e.target.value })} />
            <Field
              className="w-36" label="Price in ₹" inputMode="decimal" value={t.rupees}
              error={fields[`tiers.${i}.pricePaise`] && 'Enter ₹1 to ₹1,00,000'}
              onChange={(e) => change('tiers', t.key, { rupees: e.target.value })}
            />
            {form.tiers.length > 1 && (
              <button type="button" className="mt-7 min-h-11 cursor-pointer underline" onClick={() => remove('tiers', t.key)}>
                Remove {t.name || 'tier'}
              </button>
            )}
          </div>
        ))}
        {fields.tiers && <p className="text-sm text-alert">{fields.tiers}</p>}
        <button type="button" className="button-quiet justify-self-start" onClick={() => add('tiers', { name: '', rupees: '' })}>Add tier</button>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-3 text-lg font-semibold">Sections, from the stage backwards</legend>
        {form.sections.map((s, i) => (
          <div key={s.key} className="flex flex-wrap items-start gap-3">
            <Field className="w-44" label="Section name" value={s.name} error={fields[`sections.${i}.name`]} onChange={(e) => change('sections', s.key, { name: e.target.value })} />
            <Field
              as="select" className="w-36" label="Tier" error={fields[`sections.${i}.tier`]}
              value={form.tiers.some((t) => t.key === s.tierKey) ? s.tierKey : ''}
              onChange={(e) => change('sections', s.key, { tierKey: Number(e.target.value) })}
            >
              <option value="" disabled>Choose</option>
              {form.tiers.map((t) => <option key={t.key} value={t.key}>{t.name || 'Unnamed'}</option>)}
            </Field>
            <Field className="w-24" label="Rows" type="number" min="1" value={s.rows || ''} error={fields[`sections.${i}.rows`]} onChange={(e) => change('sections', s.key, { rows: clamp(e.target.value, LIMITS.MAX_ROWS_PER_SECTION) })} />
            <Field className="w-32" label="Seats per row" type="number" min="1" value={s.seatsPerRow || ''} error={fields[`sections.${i}.seatsPerRow`]} onChange={(e) => change('sections', s.key, { seatsPerRow: clamp(e.target.value, LIMITS.MAX_SEATS_PER_ROW) })} />
            {form.sections.length > 1 && (
              <button type="button" className="mt-7 min-h-11 cursor-pointer underline" onClick={() => remove('sections', s.key)}>
                Remove {s.name || 'section'}
              </button>
            )}
          </div>
        ))}
        {fields.sections && <p className="text-sm text-alert">{fields.sections}</p>}
        <button type="button" className="button-quiet justify-self-start" onClick={() => add('sections', { name: '', tierKey: form.tiers[0]?.key, rows: 5, seatsPerRow: 10 })}>Add section</button>
      </fieldset>

      <div className="rounded-md bg-ticket-pale p-5">
        <p className="mb-4 font-semibold">Preview: {total} seats{tooMany && `. The limit is ${LIMITS.MAX_SEATS_PER_EVENT}.`}</p>
        {preview.length > 0 && (
          <SeatMap
            plain
            tiers={form.tiers.map((t) => ({ id: t.key, name: t.name, pricePaise: 0 }))}
            seats={preview.map((s, i) => ({ ...s, id: i, tierId: s.tier, state: 'available' }))}
          />
        )}
      </div>
      <div className="flex items-center gap-4">
        <button className="button" disabled={busy || tooMany}>Save seat map</button>
        {saved.seats.length > 0 && <p className="text-ink-soft">{saved.seats.length} seats saved. Saving again replaces them.</p>}
      </div>
    </form>
  );
}

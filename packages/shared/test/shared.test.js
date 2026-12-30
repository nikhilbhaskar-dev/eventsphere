import { describe, expect, it } from 'vitest';
import {
  canTransition, ORDER_STATUS, ORDER_TRANSITIONS, createEventSchema, formatPaise, layoutSeats, rowLabel, rupeesToPaise, seatMapSchema, signupSchema,
} from '../src/index.js';

describe('money', () => {
  it.each([['499', 49900], ['499.5', 49950], ['0.07', 7], ['19.99', 1999], [' 10 ', 1000]])(
    'reads %s rupees as %i paise', (input, paise) => expect(rupeesToPaise(input)).toBe(paise),
  );
  it.each(['', '-1', '1.234', '1e3', 'abc', '1,000'])('rejects %j', (input) => {
    expect(rupeesToPaise(input)).toBeNull();
  });
  it('formats paise in Indian style', () => {
    expect(formatPaise(15000000)).toBe('₹1,50,000');
    expect(formatPaise(49950)).toBe('₹499.50');
  });
});

describe('seat layout', () => {
  it('labels rows past Z', () => {
    expect([0, 25, 26, 51, 52].map(rowLabel)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA']);
  });
  it('centres narrow sections and never puts two seats on one spot', () => {
    const seats = layoutSeats([
      { name: 'Front', tier: 'A', rows: 2, seatsPerRow: 4 },
      { name: 'Back', tier: 'B', rows: 3, seatsPerRow: 9 },
    ]);
    expect(seats).toHaveLength(35);
    expect(new Set(seats.map((s) => `${s.x},${s.y}`)).size).toBe(35);
    expect(seats[0]).toMatchObject({ rowLabel: 'A', seatNumber: 1, x: 2, y: 0 });
    expect(seats[8]).toMatchObject({ section: 'Back', x: 0, y: 3 });
  });
});

describe('order states', () => {
  const states = Object.values(ORDER_STATUS);
  it('lists every state, and only moves to real states', () => {
    expect(Object.keys(ORDER_TRANSITIONS).sort()).toEqual([...states].sort());
    for (const to of Object.values(ORDER_TRANSITIONS).flat()) expect(states).toContain(to);
  });
  it('matches the diagram in the design', () => {
    const allowed = states.flatMap((a) => states.filter((b) => canTransition(a, b)).map((b) => `${a}>${b}`));
    expect(allowed.sort()).toEqual([
      'held>payment_pending', 'held>expired', 'held>released',
      'payment_pending>confirmed', 'payment_pending>expired', 'payment_pending>released', 'payment_pending>refund_pending',
      'expired>confirmed', 'expired>refund_pending', 'released>refund_pending', 'confirmed>refund_pending',
      'refund_pending>refunded', 'refund_pending>refund_failed', 'refund_failed>refund_pending',
    ].sort());
    expect(canTransition('nonsense', 'held')).toBe(false);
  });
});

describe('schemas', () => {
  it('cleans up emails and defaults to attendee', () => {
    const r = signupSchema.parse({ name: ' Asha ', email: ' Asha@Example.COM ', password: 'long enough' });
    expect(r).toMatchObject({ name: 'Asha', email: 'asha@example.com', role: 'attendee' });
  });
  it('rejects unknown fields and roles', () => {
    const base = { name: 'A', email: 'a@b.co', password: 'long enough' };
    expect(signupSchema.safeParse({ ...base, isAdmin: true }).success).toBe(false);
    expect(signupSchema.safeParse({ ...base, role: 'admin' }).success).toBe(false);
  });
  it('rejects a sale that opens after the event, across time zones', () => {
    const e = { title: 'T', venue: 'V', startsAt: '2030-01-01T10:00:00+05:30' };
    expect(createEventSchema.safeParse({ ...e, saleStartsAt: '2030-01-01T04:29:00Z' }).success).toBe(true);
    expect(createEventSchema.safeParse({ ...e, saleStartsAt: '2030-01-01T04:31:00Z' }).success).toBe(false);
  });
  it('rejects unknown tiers, duplicate names, fractional paise and oversized maps', () => {
    const tiers = [{ name: 'A', pricePaise: 10000 }];
    const section = { name: 'S', tier: 'A', rows: 2, seatsPerRow: 2 };
    const ok = (map) => seatMapSchema.safeParse(map).success;
    expect(ok({ tiers, sections: [section] })).toBe(true);
    expect(ok({ tiers, sections: [{ ...section, tier: 'B' }] })).toBe(false);
    expect(ok({ tiers, sections: [section, { ...section, name: 's' }] })).toBe(false);
    expect(ok({ tiers: [{ name: 'A', pricePaise: 100.5 }], sections: [section] })).toBe(false);
    const big = { ...section, rows: 60, seatsPerRow: 60 };
    expect(ok({ tiers, sections: [big, { ...big, name: 'S2' }] })).toBe(false);
  });
});

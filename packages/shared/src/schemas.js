import { z } from 'zod';
import { LIMITS, ROLES } from './constants.js';

const text = (max) => z.string().trim().min(1, 'Required').max(max);
const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email')).pipe(z.string().max(254));
const dateTime = z.iso.datetime({ offset: true, error: 'Enter a valid date and time' });

export const idSchema = z.uuid();

export const signupSchema = z.strictObject({
  name: text(100),
  email,
  // The upper limit stops huge passwords from tying up the hashing function.
  password: z.string().min(10, 'Use at least 10 characters').max(128),
  role: z.enum(Object.values(ROLES)).default(ROLES.ATTENDEE),
});

export const loginSchema = z.strictObject({
  email,
  password: z.string().min(1, 'Required').max(128),
});

const eventFields = {
  title: text(140),
  description: z.string().trim().max(4000),
  venue: text(200),
  startsAt: dateTime,
  saleStartsAt: dateTime,
  maxSeatsPerUser: z.int().min(1).max(LIMITS.MAX_SEATS_PER_USER),
  waitingRoomEnabled: z.boolean(),
};

/** True when the sale opens before the event, or when either date is missing. */
const saleIsBeforeStart = (e) =>
  !e.startsAt || !e.saleStartsAt || new Date(e.saleStartsAt) < new Date(e.startsAt);
const saleOrderError = { path: ['saleStartsAt'], message: 'Sales must open before the event starts' };

export const createEventSchema = z
  .strictObject({
    ...eventFields,
    description: eventFields.description.default(''),
    maxSeatsPerUser: eventFields.maxSeatsPerUser.default(LIMITS.DEFAULT_SEATS_PER_USER),
    waitingRoomEnabled: eventFields.waitingRoomEnabled.default(false),
  })
  .refine(saleIsBeforeStart, saleOrderError);

export const updateEventSchema = z
  .strictObject(eventFields)
  .partial()
  .refine((e) => Object.keys(e).length > 0, 'Send at least one field to change')
  .refine(saleIsBeforeStart, saleOrderError);

const hasUniqueNames = (items) => new Set(items.map((i) => i.name.toLowerCase())).size === items.length;

export const seatMapSchema = z
  .strictObject({
    tiers: z
      .array(
        z.strictObject({
          name: text(40),
          pricePaise: z.int().min(LIMITS.MIN_PRICE_PAISE).max(LIMITS.MAX_PRICE_PAISE),
        }),
      )
      .min(1)
      .max(10)
      .refine(hasUniqueNames, 'Tier names must be different'),
    sections: z
      .array(
        z.strictObject({
          name: text(40),
          tier: text(40),
          rows: z.int().min(1).max(LIMITS.MAX_ROWS_PER_SECTION),
          seatsPerRow: z.int().min(1).max(LIMITS.MAX_SEATS_PER_ROW),
        }),
      )
      .min(1)
      .max(20)
      .refine(hasUniqueNames, 'Section names must be different'),
  })
  .superRefine((map, ctx) => {
    const tierNames = new Set(map.tiers.map((t) => t.name));
    map.sections.forEach((s, i) => {
      if (!tierNames.has(s.tier)) {
        ctx.addIssue({ code: 'custom', path: ['sections', i, 'tier'], message: 'Choose one of the price tiers' });
      }
    });
    if (countSeats(map.sections) > LIMITS.MAX_SEATS_PER_EVENT) {
      ctx.addIssue({
        code: 'custom',
        path: ['sections'],
        message: `An event can have at most ${LIMITS.MAX_SEATS_PER_EVENT} seats`,
      });
    }
  });

export const holdSchema = z.strictObject({
  seatIds: z
    .array(z.int32().positive())
    .min(1, 'Choose at least one seat')
    .max(LIMITS.MAX_SEATS_PER_USER)
    .refine((ids) => new Set(ids).size === ids.length, 'Each seat can be listed once'),
});

/** What the payment window gives the browser. The server checks all of it. */
export const verifyPaymentSchema = z.strictObject({
  paymentId: z.string().min(1).max(100),
  signature: z.string().min(1).max(200),
});

export const checkInSchema = z.strictObject({ code: z.string().trim().min(1, 'Scan or type a code').max(200) });

export const idempotencyKeySchema = z.string().regex(/^[\w-]{8,100}$/);

export const addStaffSchema = z.strictObject({ email });

/**
 * @param {{ rows: number, seatsPerRow: number }[]} sections
 * @returns {number}
 */
export function countSeats(sections) {
  return sections.reduce((sum, s) => sum + s.rows * s.seatsPerRow, 0);
}

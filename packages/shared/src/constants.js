export const ROLES = Object.freeze({ ATTENDEE: 'attendee', ORGANIZER: 'organizer' });

export const EVENT_STATUS = Object.freeze({
  DRAFT: 'draft',
  PUBLISHED: 'published',
  CANCELLED: 'cancelled',
});

export const LIMITS = Object.freeze({
  MAX_SEATS_PER_EVENT: 5000,
  MAX_ROWS_PER_SECTION: 60,
  MAX_SEATS_PER_ROW: 60,
  DEFAULT_SEATS_PER_USER: 6,
  MAX_SEATS_PER_USER: 20,
  HOLD_MINUTES: 8,
  MIN_CHECKOUT_SECONDS: 60, // a hold needs this long left to start paying
  CANCEL_HOURS_BEFORE: 24,
  PAYMENT_CHECK_MINUTES: 10, // after the hold has ended
  LINE_OPENS_MINUTES_BEFORE: 30, // people can join a waiting room this long before sales
  MIN_PRICE_PAISE: 100,
  MAX_PRICE_PAISE: 10_000_000, // 1 lakh rupees
});

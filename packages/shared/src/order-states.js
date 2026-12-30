export const ORDER_STATUS = Object.freeze({
  HELD: 'held',
  PAYMENT_PENDING: 'payment_pending',
  CONFIRMED: 'confirmed',
  EXPIRED: 'expired',
  RELEASED: 'released',
  REFUND_PENDING: 'refund_pending',
  REFUNDED: 'refunded',
  REFUND_FAILED: 'refund_failed',
});

/** Every allowed move. Anything not listed is rejected. Diagram: docs/DESIGN.md section 5. */
export const ORDER_TRANSITIONS = Object.freeze({
  held: ['payment_pending', 'expired', 'released'],
  payment_pending: ['confirmed', 'expired', 'released', 'refund_pending'],
  expired: ['confirmed', 'refund_pending'],
  released: ['refund_pending'],
  confirmed: ['refund_pending'],
  refund_pending: ['refunded', 'refund_failed'],
  refund_failed: ['refund_pending'],
  refunded: [],
});

/**
 * @param {string} from
 * @param {string} to
 * @returns {boolean}
 */
export function canTransition(from, to) {
  return ORDER_TRANSITIONS[from]?.includes(to) ?? false;
}

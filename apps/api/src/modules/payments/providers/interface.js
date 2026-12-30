/**
 * What the rest of the app knows about payments. Razorpay and the fake provider
 * both implement it, so no other file mentions Razorpay.
 *
 * @typedef {object} ProviderPayment
 * @property {string} paymentId
 * @property {string | null} providerOrderId
 * @property {number} amountPaise
 * @property {string} currency
 * @property {boolean} captured true only when the money has really been taken
 *
 * @typedef {object} ProviderRefund
 * @property {string} providerRefundId
 * @property {string | null} refundKey our own refund ID and try number, sent along when we created it
 * @property {'submitted' | 'processed' | 'failed'} status
 *
 * @typedef {object} ProviderEvent
 * @property {string} eventId the same for every delivery of one event
 * @property {string} type
 * @property {object} payload stored as received, and read later with parseEvent
 *
 * @typedef {object} PaymentProvider
 * @property {'razorpay' | 'fake'} name
 * @property {(o: { orderId: string, amountPaise: number }) => Promise<string>} createOrder
 *   returns the provider's order ID
 * @property {() => object} publicDetails safe to send to the browser
 * @property {(p: { providerOrderId: string, paymentId: string, signature: string }) => boolean} isValidCheckout
 * @property {(paymentId: string) => Promise<ProviderPayment>} fetchPayment
 * @property {(providerOrderId: string) => Promise<ProviderPayment[]>} listPayments
 * @property {(r: { refundKey: string, paymentId: string, amountPaise: number }) => Promise<ProviderRefund>} createRefund
 *   calling it again with the same refundKey must not refund twice
 * @property {(providerRefundId: string) => Promise<ProviderRefund>} fetchRefund
 * @property {(rawBody: Buffer, headers: object) => ProviderEvent} readWebhook
 *   checks the signature, or throws InvalidSignature
 * @property {(payload: object) => { payment?: ProviderPayment, refund?: ProviderRefund }} parseEvent
 *   returns an empty object for events we do not use
 */

/** The provider could not do what we asked. */
export class ProviderError extends Error {
  /** @param {string} message @param {{ retryable: boolean }} options retryable: trying again may work */
  constructor(message, { retryable }) {
    super(message);
    this.retryable = retryable;
  }
}

export class InvalidSignature extends Error {}

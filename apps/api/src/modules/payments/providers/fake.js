import { randomBytes, randomUUID } from 'node:crypto';
import { InvalidSignature, ProviderError } from './interface.js';
import { isSignedBy, sign } from './signature.js';

/**
 * A stand-in for Razorpay, for tests and for development without keys.
 * It follows the same rules: signatures, idempotent refunds and signed webhooks.
 * Everything lives in memory and no money exists.
 * @returns {import('./interface.js').PaymentProvider & Record<string, any>}
 */
export function createFakeProvider(name = 'fake') {
  const secret = randomBytes(32).toString('hex');
  const payments = new Map();
  const refunds = new Map();
  const newId = (prefix) => `${prefix}_fake_${randomUUID().replaceAll('-', '')}`;

  const provider = {
    name,
    /** Tests set this to make the next calls fail, for example with a timeout. */
    failNext: [],
    /** Tests set this to 'submitted' or 'failed' to choose how refunds answer. */
    refundStatus: 'processed',
    refundCalls: 0,

    async createOrder() {
      throwIfAsked('createOrder');
      return newId('order');
    },
    publicDetails: () => ({}),
    isValidCheckout: ({ providerOrderId, paymentId, signature }) =>
      isSignedBy(`${providerOrderId}|${paymentId}`, signature, secret),
    async fetchPayment(paymentId) {
      throwIfAsked('fetchPayment');
      const payment = payments.get(paymentId);
      if (!payment) throw new ProviderError('No such payment', { retryable: false });
      return payment;
    },
    async listPayments(providerOrderId) {
      throwIfAsked('listPayments');
      return [...payments.values()].filter((p) => p.providerOrderId === providerOrderId);
    },
    async createRefund({ refundKey }) {
      provider.refundCalls += 1;
      throwIfAsked('createRefund');
      if (!refunds.has(refundKey)) {
        refunds.set(refundKey, { providerRefundId: newId('rfnd'), refundKey, status: provider.refundStatus });
      }
      throwIfAsked('createRefund:lostReply');
      return { ...refunds.get(refundKey) };
    },
    async fetchRefund(providerRefundId) {
      const refund = [...refunds.values()].find((r) => r.providerRefundId === providerRefundId);
      if (!refund) throw new ProviderError('No such refund', { retryable: false });
      return { ...refund };
    },
    readWebhook(rawBody, headers) {
      if (!isSignedBy(rawBody, headers['x-fake-signature'], secret)) throw new InvalidSignature();
      const { eventId, type, payload } = JSON.parse(rawBody.toString());
      return { eventId, type, payload };
    },
    parseEvent: (payload) => payload,

    // What follows plays the part of the buyer and of Razorpay's servers.

    /** The buyer pays. Returns what Razorpay Checkout would give the browser. */
    pay({ providerOrderId, amountPaise, currency = 'INR', captured = true }) {
      const paymentId = newId('pay');
      payments.set(paymentId, { paymentId, providerOrderId, amountPaise, currency, captured });
      return { paymentId, signature: sign(`${providerOrderId}|${paymentId}`, secret) };
    },
    capture: (paymentId) => Object.assign(payments.get(paymentId), { captured: true }),
    /** Every refund the provider really made. */
    madeRefunds: () => [...refunds.values()],
    settleRefunds(status) {
      for (const refund of refunds.values()) refund.status = status;
    },
    signWebhook(event) {
      const body = JSON.stringify(event);
      return { body, headers: { 'x-fake-signature': sign(body, secret) } };
    },
  };

  function throwIfAsked(call) {
    const at = provider.failNext.findIndex((f) => f.call === call);
    if (at === -1) return;
    const [{ retryable = true }] = provider.failNext.splice(at, 1);
    throw new ProviderError(`Simulated failure of ${call}`, { retryable });
  }
  return provider;
}

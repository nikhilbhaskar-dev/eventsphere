import { createHash } from 'node:crypto';
import { InvalidSignature, ProviderError } from './interface.js';
import { isSignedBy } from './signature.js';

const TIMEOUT_MS = 8000;
// Minutes. 12 is the shortest Razorpay allows. Payments authorised later than this
// are not captured, and Razorpay returns that money itself.
const CAPTURE_WINDOW = 12;

/** Only "captured" counts. A payment already refunded elsewhere must not buy seats. */
const toPayment = (p) => ({
  paymentId: p.id,
  providerOrderId: p.order_id ?? null,
  amountPaise: p.amount,
  currency: p.currency,
  captured: p.status === 'captured',
});

const toRefund = (r) => ({
  providerRefundId: r.id,
  refundKey: r.notes?.refundKey ?? null,
  status: r.status === 'processed' || r.status === 'failed' ? r.status : 'submitted',
});

/**
 * Talks to Razorpay directly with fetch. We need five calls, and the refund
 * idempotency header must be under our control, so no SDK is used.
 * @returns {import('./interface.js').PaymentProvider}
 */
export function createRazorpayProvider({ keyId, keySecret, webhookSecret, baseUrl = 'https://api.razorpay.com/v1' }) {
  const authorization = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`;

  async function call(method, path, body, headers = {}) {
    let res;
    let data;
    try {
      res = await fetch(baseUrl + path, {
        method,
        headers: { authorization, 'content-type': 'application/json', ...headers },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      data = await res.json();
    } catch (err) {
      // No usable answer: it may or may not have worked, so it is worth asking again.
      throw new ProviderError(`Razorpay did not answer: ${err.name}`, { retryable: true });
    }
    if (res.ok) return data;
    // 401 means our keys are wrong. That is ours to fix, not a final answer about a refund.
    const retryable = res.status >= 500 || [401, 408, 409, 429].includes(res.status);
    throw new ProviderError(`Razorpay said ${res.status}: ${data?.error?.description ?? 'no reason'}`, { retryable });
  }
  const id = encodeURIComponent;

  return {
    name: 'razorpay',
    publicDetails: () => ({ keyId }),

    async createOrder({ orderId, amountPaise }) {
      const order = await call('POST', '/orders', {
        amount: amountPaise,
        currency: 'INR',
        receipt: orderId,
        payment: {
          capture: 'automatic',
          capture_options: {
            automatic_expiry_period: CAPTURE_WINDOW,
            manual_expiry_period: CAPTURE_WINDOW,
            refund_speed: 'normal',
          },
        },
      });
      return order.id;
    },

    isValidCheckout: ({ providerOrderId, paymentId, signature }) =>
      isSignedBy(`${providerOrderId}|${paymentId}`, signature, keySecret),

    fetchPayment: async (paymentId) => toPayment(await call('GET', `/payments/${id(paymentId)}`)),

    listPayments: async (providerOrderId) =>
      (await call('GET', `/orders/${id(providerOrderId)}/payments`)).items.map(toPayment),

    // A retry must send exactly the same body, so nothing here may change between tries.
    createRefund: async ({ refundKey, paymentId, amountPaise }) =>
      toRefund(await call(
        'POST',
        `/payments/${id(paymentId)}/refund`,
        { amount: amountPaise, speed: 'normal', notes: { refundKey } },
        { 'x-refund-idempotency': refundKey },
      )),

    fetchRefund: async (providerRefundId) => toRefund(await call('GET', `/refunds/${id(providerRefundId)}`)),

    readWebhook(rawBody, headers) {
      if (!isSignedBy(rawBody, headers['x-razorpay-signature'], webhookSecret)) throw new InvalidSignature();
      const payload = JSON.parse(rawBody.toString());
      const eventId = headers['x-razorpay-event-id'] ?? createHash('sha256').update(rawBody).digest('hex');
      return { eventId, type: String(payload.event), payload };
    },

    parseEvent({ event, payload }) {
      if (event === 'payment.captured' || event === 'order.paid') return { payment: toPayment(payload.payment.entity) };
      if (event === 'refund.processed' || event === 'refund.failed') {
        // Trust the event name. Razorpay's own samples show status fields that disagree with it.
        return { refund: { ...toRefund(payload.refund.entity), status: event.split('.')[1] } };
      }
      return {};
    },
  };
}

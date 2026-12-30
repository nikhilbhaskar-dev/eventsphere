import { checkOrderPayment, deliverOrder, processWebhook, relayOutbox, sendRefund, TOPICS } from '@eventsphere/api';

/**
 * One handler per topic. SQS can deliver any message more than once, so each of
 * these must be safe to repeat. An error means "try again later".
 */
const HANDLERS = {
  [TOPICS.ORDER_CONFIRMED]: (deps, { orderId }) => deliverOrder(deps, orderId),
  [TOPICS.REFUND_REQUESTED]: ({ pool, provider }, { refundId }) => sendRefund(pool, provider, refundId),
  [TOPICS.PAYMENT_CHECK]: ({ pool, provider }, { orderId }) => checkOrderPayment(pool, provider, orderId),
  [TOPICS.WEBHOOK_RETRY]: ({ pool, provider }, { webhookId }) => processWebhook(pool, provider, webhookId),
};

/**
 * @param {object} deps
 * @param {string} body
 */
export async function handleMessage(deps, body) {
  const { topic, payload } = JSON.parse(body);
  const handler = HANDLERS[topic];
  if (!handler) throw new Error(`No handler for topic ${topic}`);
  await handler(deps, payload);
}

/**
 * Handles messages side by side. One failure does not affect the others.
 * @param {object} deps
 * @template {{ id: string, body: string }} T
 * @param {T[]} messages
 * @returns {Promise<{ done: T[], failed: T[] }>}
 */
export async function handleBatch(deps, messages) {
  const done = [];
  const failed = [];
  await Promise.all(
    messages.map(async (message) => {
      try {
        await handleMessage(deps, message.body);
        done.push(message);
      } catch (err) {
        console.error(`Message ${message.id} failed:`, err.message);
        failed.push(message);
      }
    }),
  );
  // Handling a message can create more work. For example, finding a payment
  // confirms an order, and that order needs tickets.
  await relayOutbox(deps.pool, deps.queue).catch((err) => console.error('Relay failed:', err.message));
  return { done, failed };
}

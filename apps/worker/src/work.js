import { relayOutbox } from '@eventsphere/api';
import { handleBatch } from './handlers.js';

/**
 * Handles every job that is due, then returns. Failed ones stay in the queue.
 * @returns {Promise<number>} how many it tried
 */
export async function workThroughJobs(deps) {
  let count = 0;
  for (;;) {
    await relayOutbox(deps.pool, deps.queue);
    const messages = await deps.queue.receive();
    if (messages.length === 0) return count;
    const { done } = await handleBatch(deps, messages);
    await deps.queue.remove(done);
    count += messages.length;
  }
}

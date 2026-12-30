import { setTimeout as wait } from 'node:timers/promises';
import { handleBatch } from './handlers.js';

/**
 * Does what AWS does for Lambda: takes messages from the queue, and deletes only
 * those that succeeded. The rest come back after the queue's visibility timeout.
 * @returns {{ stop: () => Promise<void> }} stop waits for current work to finish
 */
export function startConsumer(deps) {
  const { queue } = deps;
  const controller = new AbortController();
  const { signal } = controller;
  const running = (async () => {
    while (!signal.aborted) {
      try {
        const { done } = await handleBatch(deps, await queue.receive(signal));
        await queue.remove(done);
      } catch (err) {
        if (signal.aborted) break;
        console.error('Queue unavailable, trying again:', err.message);
        await wait(3000, undefined, { signal }).catch(() => {});
      }
    }
  })();
  return {
    async stop() {
      controller.abort();
      await running;
    },
  };
}

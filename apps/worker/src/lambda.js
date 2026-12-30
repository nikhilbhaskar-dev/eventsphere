// The two entry points on AWS.
import { loadSecrets } from '@eventsphere/api/aws';
import { createDeps } from './deps.js';
import { handleBatch } from './handlers.js';
import { runMaintenance } from './maintenance.js';

// Created once and reused while this Lambda instance stays warm.
let deps;
const getDeps = () => {
  deps ??= loadSecrets().then(() => createDeps());
  deps.catch(() => { deps = undefined; }); // try again on the next call
  return deps;
};

/** Called by SQS. Only the failed messages go back to the queue. */
export async function onMessages(event) {
  const { failed } = await handleBatch(await getDeps(), event.Records.map((r) => ({ id: r.messageId, body: r.body })));
  return { batchItemFailures: failed.map((m) => ({ itemIdentifier: m.id })) };
}

/** Called by a schedule. */
export async function onSchedule() {
  return { checked: await runMaintenance(await getDeps()) };
}

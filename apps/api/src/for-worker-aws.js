// What only the split setup needs. Kept apart, because loading the AWS and email
// libraries slows the start of a small server that never uses them.
export { createMailer } from './mailer.js';
export { createQueue } from './queue.js';
export { loadSecrets } from './secrets.js';
export { createStorage } from './storage.js';

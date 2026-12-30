// Starts the API for browser tests, with its own freshly seeded local database.
import { CreateQueueCommand, PurgeQueueCommand, SQSClient } from '@aws-sdk/client-sqs';
import pg from 'pg';
import { createClient } from 'redis';
import { runMigrations } from '../apps/api/scripts/run-migrations.js';

const base = 'postgres://eventsphere:local_only@localhost:5434';
const url = `${base}/eventsphere_e2e`;
const redisUrl = 'redis://localhost:6380/1'; // number 1 is only for these tests

const admin = new pg.Client({ connectionString: `${base}/eventsphere` });
await admin.connect();
await admin.query('DROP DATABASE IF EXISTS eventsphere_e2e WITH (FORCE)');
await admin.query('CREATE DATABASE eventsphere_e2e');
await admin.end();
// Otherwise signups from earlier runs count towards the hourly limit.
const redis = await createClient({ url: redisUrl }).connect();
await redis.flushDb();
await redis.close();
// Its own queue, so a worker you are running yourself cannot take these messages.
const endpoint = 'http://localhost:9324';
const sqs = new SQSClient({ endpoint, region: 'local', credentials: { accessKeyId: 'local', secretAccessKey: 'local' } });
const { QueueUrl: queueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: 'eventsphere-e2e' }));
await sqs.send(new PurgeQueueCommand({ QueueUrl: queueUrl }));
sqs.destroy();
await runMigrations(url, 'up', { log: () => {} });

Object.assign(process.env, {
  NODE_ENV: 'development',
  PORT: process.env.API_PORT,
  WEB_ORIGIN: `http://localhost:${process.env.WEB_PORT}`,
  DATABASE_URL: url,
  REDIS_URL: redisUrl,
  PAYMENT_PROVIDER: 'fake',
  QUEUE_URL: queueUrl,
  TICKET_SIGNING_SECRET: 'only-for-tests-only-for-tests-only-for-tests',
  SEED_PASSWORD: 'e2e-local-password',
});
await import('../apps/api/scripts/seed.js');
if (process.env.RUN_MODE === 'single') {
  await import('../apps/worker/src/single.js');
} else {
  await import('../apps/api/src/server.js');
  await import('../apps/worker/src/local.js');
}

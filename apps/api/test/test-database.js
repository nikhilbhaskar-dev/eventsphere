// Tests erase this database, so it must be local and clearly named as a test database.
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://eventsphere:local_only@localhost:5434/eventsphere_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';

/** Each test file gets its own copy, so one file's worker cannot take another's messages. */
export const COPY_NAME = /^(.+)_[0-9a-f]{8}_test$/;

const { hostname, pathname } = new URL(TEST_DATABASE_URL);
if (!['localhost', '127.0.0.1'].includes(hostname) || !pathname.endsWith('_test')) {
  throw new Error('Tests only run against a local database whose name ends in _test');
}

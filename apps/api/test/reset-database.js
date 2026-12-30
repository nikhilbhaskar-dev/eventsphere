import pg from 'pg';
import { runMigrations } from '../scripts/run-migrations.js';
import { COPY_NAME, TEST_DATABASE_URL } from './test-database.js';

/** Runs once before all API tests. Also proves that every migration can be undone. */
export default async function resetDatabase() {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  // Copies left behind by a run that was stopped. Only names made by useApi match.
  const base = new URL(TEST_DATABASE_URL).pathname.slice(1).replace(/_test$/, '');
  const { rows } = await client.query('SELECT datname FROM pg_database');
  for (const { datname } of rows) {
    if (COPY_NAME.exec(datname)?.[1] === base) await client.query(`DROP DATABASE "${datname}" WITH (FORCE)`);
  }
  await client.end();
  const log = () => {};
  await runMigrations(TEST_DATABASE_URL, 'up', { log });
  await runMigrations(TEST_DATABASE_URL, 'down', { log, count: Infinity });
  await runMigrations(TEST_DATABASE_URL, 'up', { log });
}

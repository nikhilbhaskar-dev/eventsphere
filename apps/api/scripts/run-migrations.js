import { fileURLToPath } from 'node:url';
import { runner } from 'node-pg-migrate';

/**
 * @param {string} databaseUrl must be a direct connection, not a pooled one
 * @param {'up' | 'down'} direction down undoes only the latest migration
 */
export function runMigrations(databaseUrl, direction = 'up', { count, log = console.log } = {}) {
  return runner({
    databaseUrl,
    direction,
    count: count ?? (direction === 'up' ? Infinity : 1),
    dir: fileURLToPath(new URL('../migrations', import.meta.url)),
    migrationsTable: 'migrations',
    log,
  });
}

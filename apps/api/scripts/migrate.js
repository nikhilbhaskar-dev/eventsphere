import { isConnectionString } from '../src/config.js';
import { runMigrations } from './run-migrations.js';

const direction = process.argv[2];
const url = process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
if (!['up', 'down'].includes(direction) || !url) {
  console.error('Usage: migrate.js up|down, with DIRECT_DATABASE_URL or DATABASE_URL set');
  process.exit(1);
}
if (!isConnectionString(url, 'postgres', 'postgresql')) {
  console.error('The database setting is not a plain postgresql:// address. Remove quotes and any command around it');
  process.exit(1);
}
const done = await runMigrations(url, direction);
console.log(done.length ? `Done: ${done.map((m) => m.name).join(', ')}` : 'Nothing to do');

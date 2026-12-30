// Run before a new version starts. It fails if a setting is wrong, the database or
// Redis cannot be reached, or a migration is missing. It changes nothing.
import { readdir } from 'node:fs/promises';
import { createClient } from 'redis';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { loadSecrets } from '../src/secrets.js';

try {
  await loadSecrets();
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, { max: 1 });
  const { rows } = await pool.query('SELECT name FROM migrations').catch((err) => {
    if (err.code === '42P01') return { rows: [] }; // the table does not exist yet
    throw new Error(`Database: ${err.message}`);
  });
  await pool.end();
  const applied = new Set(rows.map((r) => r.name));
  const files = await readdir(new URL('../migrations', import.meta.url));
  const missing = files.map((f) => f.replace(/\.sql$/, '')).filter((name) => !applied.has(name));
  if (missing.length) throw new Error(`Run the migrations first. Missing: ${missing.join(', ')}`);

  const redis = createClient({ url: config.redisUrl, socket: { connectTimeout: 5000, reconnectStrategy: false } });
  redis.on('error', () => {}); // connect() reports it
  await redis.connect().then(() => redis.ping()).catch((err) => {
    throw new Error(`Redis: ${err.code ?? err.message}`);
  });
  redis.destroy();
  console.log('Settings, database, migrations and Redis are fine');
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

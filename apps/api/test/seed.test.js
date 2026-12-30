import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { useApi } from './helpers.js';

const api = useApi();
const script = fileURLToPath(new URL('../scripts/seed.js', import.meta.url));
const SEED_PASSWORD = 'a public demo password';
const seed = async (args, url = api.pool.options.connectionString) =>
  (await promisify(execFile)(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, DATABASE_URL: url, SEED_PASSWORD } })).stdout;

describe('demo data for the public website', () => {
  it('needs --live for a database on another machine', async () => {
    await expect(seed([], 'postgres://x@db.example.invalid/x')).rejects.toThrow(/without --live/);
  });

  it('lets the public organizer login manage only the practice event', async () => {
    expect(await seed(['--live'])).toContain('Events added: 3');
    const visitor = api.browser();
    expect((await visitor.post('/auth/login', { email: 'organizer@example.com', password: SEED_PASSWORD })).status).toBe(200);
    expect((await visitor.get('/events/mine')).body.events.map((e) => e.title)).toEqual(['Open Mic Night']);
    const { body } = await visitor.get('/events');
    const main = body.events.find((e) => e.title === 'Monsoon Strings');
    expect((await visitor.post(`/events/${main.id}/cancel`)).status).toBe(404);
    expect((await api.browser().post('/auth/login', { email: 'box-office@example.com', password: SEED_PASSWORD })).status).toBe(401);
  });

  it('adds back only what is missing', async () => {
    expect(await seed(['--live'])).toContain('Events added: 0');
    await api.pool.query("UPDATE events SET status = 'cancelled' WHERE title = 'Open Mic Night'");
    expect(await seed(['--live'])).toContain('Events added: 1');
  });
});

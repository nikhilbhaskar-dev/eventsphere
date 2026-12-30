import { describe, expect, it } from 'vitest';
import { ORIGIN, uniqueEmail, useApi } from './helpers.js';

const api = useApi();

describe('auth', () => {
  it('signs up, stays signed in, and signs out for good', async () => {
    const user = await api.signUp();
    expect((await user.get('/auth/me')).body.user.email).toBe(user.email);

    const oldCookie = user.getCookie();
    expect((await user.post('/auth/logout')).status).toBe(204);
    user.setCookie(oldCookie); // a stolen copy of the cookie must stop working too
    expect((await user.get('/auth/me')).status).toBe(401);
  });

  it('sets a cookie that scripts cannot read', async () => {
    const res = await api.browser().post('/auth/signup', {
      name: 'A', email: uniqueEmail(), password: 'long enough pw',
    });
    expect(res.setCookie).toMatch(/HttpOnly/);
    expect(res.setCookie).toMatch(/SameSite=Lax/);
    expect(JSON.stringify(res.body)).not.toMatch(/hash|password/i);
  });

  it('never stores the password or the session token as is', async () => {
    const user = await api.signUp();
    const token = user.getCookie().split('=')[1];
    const { rows } = await api.pool.query(
      `SELECT u.password_hash, s.token_hash FROM users u JOIN sessions s ON s.user_id = u.id WHERE u.id = $1`,
      [user.user.id],
    );
    expect(rows[0].password_hash).toMatch(/^scrypt\$/);
    expect(rows[0].password_hash).not.toContain(user.password);
    expect(rows[0].token_hash.toString('base64url')).not.toBe(token);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const user = await api.signUp();
    const wrong = await api.browser().post('/auth/login', { email: user.email, password: 'nope' });
    const unknown = await api.browser().post('/auth/login', { email: uniqueEmail(), password: 'nope' });
    expect(wrong.status).toBe(401);
    expect(unknown).toMatchObject({ status: wrong.status, body: wrong.body });
  });

  it('logs in with the email in any letter case', async () => {
    const user = await api.signUp();
    const res = await api.browser().post('/auth/login', { email: user.email.toUpperCase(), password: user.password });
    expect(res.status).toBe(200);
  });

  it('allows one account per email, even when two signups race', async () => {
    const body = { name: 'A', email: uniqueEmail(), password: 'long enough pw' };
    const results = await Promise.all([1, 2, 3].map(() => api.browser().post('/auth/signup', body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('rejects an expired session', async () => {
    const user = await api.signUp();
    await api.pool.query('UPDATE sessions SET expires_at = now() WHERE user_id = $1', [user.user.id]);
    expect((await user.get('/auth/me')).status).toBe(401);
  });

  it('blocks changes sent from another website or with no origin', async () => {
    const user = await api.signUp();
    const evil = await user.send('POST', '/auth/logout', {}, { origin: 'https://evil.example' });
    expect(evil.body.error.code).toBe('BAD_ORIGIN');
    const missing = await fetch(`${api.url}/auth/logout`, { method: 'POST', headers: { cookie: user.getCookie() } });
    expect(missing.status).toBe(403);
    expect((await user.get('/auth/me')).status).toBe(200);
  });

  it('explains bad input without a 500', async () => {
    const res = await api.browser().post('/auth/signup', { email: 'nope', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.details.map((d) => d.path)).toEqual(expect.arrayContaining(['name', 'email', 'password']));
    const broken = await fetch(`${api.url}/auth/login`, {
      method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{oops',
    });
    expect(broken.status).toBe(400);
  });
});

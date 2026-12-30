import { loginSchema, signupSchema } from '@eventsphere/shared';
import { Router } from 'express';
import { cookieName, requireUser } from '../../middleware/auth.js';
import { parse } from '../../validate.js';
import { checkLogin, createUser, endSession, SESSION_DAYS, startSession } from './service.js';

export function authRoutes({ pool, config, limit }) {
  const router = Router();
  const name = cookieName(config.isProduction);
  const cookieOptions = { httpOnly: true, secure: config.isProduction, sameSite: 'lax', path: '/' };

  async function signIn(req, res, user) {
    if (req.sessionToken) await endSession(pool, req.sessionToken);
    const token = await startSession(pool, user.id);
    res.cookie(name, token, { ...cookieOptions, maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000 });
  }

  router.post('/signup', async (req, res) => {
    const input = parse(signupSchema, req.body);
    await limit('signup:ip', req.ip, config.rateLimits.signupPerIp);
    const user = await createUser(pool, input);
    await signIn(req, res, user);
    res.status(201).json({ user });
  });

  router.post('/login', async (req, res) => {
    const input = parse(loginSchema, req.body);
    await limit('login:ip', req.ip, config.rateLimits.loginPerIp);
    await limit('login:email', input.email, config.rateLimits.loginPerEmail);
    const user = await checkLogin(pool, input);
    await signIn(req, res, user);
    res.json({ user });
  });

  router.post('/logout', async (req, res) => {
    if (req.sessionToken) await endSession(pool, req.sessionToken);
    res.clearCookie(name, cookieOptions);
    res.status(204).end();
  });

  router.get('/me', requireUser(), (req, res) => {
    res.json({ user: req.user });
  });

  return router;
}

import { ApiError } from '../errors.js';
import { findUserByToken } from '../modules/auth/service.js';

/** The __Host- prefix makes browsers insist on HTTPS and on this exact host. */
export const cookieName = (isProduction) => (isProduction ? '__Host-session' : 'session');

function readCookie(header = '', name) {
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

/** Sets req.user to the signed-in user, or null. */
export function loadUser({ pool, config }) {
  return async (req, _res, next) => {
    req.sessionToken = readCookie(req.get('cookie'), cookieName(config.isProduction));
    req.user = req.sessionToken ? await findUserByToken(pool, req.sessionToken) : null;
    next();
  };
}

/** Requires a signed-in user and, if given, a role. */
export function requireUser(role) {
  return (req, _res, next) => {
    if (!req.user) throw new ApiError(401, 'NOT_SIGNED_IN', 'Sign in to continue');
    if (role && req.user.role !== role) {
      throw new ApiError(403, 'WRONG_ROLE', `This needs an ${role} account`);
    }
    next();
  };
}

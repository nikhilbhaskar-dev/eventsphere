import { ApiError } from '../errors.js';

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Blocks other websites from using a visitor's cookie to change data (CSRF). */
export function requireOwnOrigin(webOrigin) {
  return (req, _res, next) => {
    if (READ_ONLY.has(req.method) || req.get('origin') === webOrigin) return next();
    throw new ApiError(403, 'BAD_ORIGIN', 'This request did not come from the EventSphere website');
  };
}

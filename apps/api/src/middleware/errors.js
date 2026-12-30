import { ApiError } from '../errors.js';

// Express needs all four parameters to recognise an error handler.
export function handleErrors(err, req, res, next) {
  if (res.headersSent) return next(err);
  let known = err;
  if (err.type === 'entity.parse.failed') known = new ApiError(400, 'INVALID_JSON', 'The request is not valid JSON');
  if (err.type === 'entity.too.large') known = new ApiError(413, 'TOO_LARGE', 'The request is too large');

  // The database is overloaded: no free connection, or a lock took too long.
  if (err.code === '55P03' || err.message === 'timeout exceeded when trying to connect') {
    res.set('Retry-After', '1');
    known = new ApiError(503, 'BUSY', 'Many people are booking right now. Try again in a moment.');
  }

  if (known instanceof ApiError) {
    const { status, code, message, details } = known;
    return res.status(status).json({ error: { code, message, details } });
  }
  console.error(`${req.method} ${req.path} failed:`, err);
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side' } });
}

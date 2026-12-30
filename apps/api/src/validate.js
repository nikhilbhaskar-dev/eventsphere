import { idSchema } from '@eventsphere/shared';
import { ApiError, notFound } from './errors.js';

/**
 * Returns cleaned input, or throws a 400 listing each problem.
 * @template T
 * @param {import('zod').ZodType<T>} schema
 * @param {unknown} input
 * @returns {T}
 */
export function parse(schema, input) {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  throw new ApiError(
    400,
    'INVALID_INPUT',
    'Some fields need attention',
    result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
  );
}

/** An ID that is not even a UUID cannot exist, so it is a 404. */
export function parseId(value, what) {
  if (!idSchema.safeParse(value).success) throw notFound(what);
  return value;
}

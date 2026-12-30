/** Carries the server's error code and any per-field messages. */
export class RequestError extends Error {
  constructor({ code, message, details } = {}, status) {
    super(message ?? 'EventSphere is not responding. Check your connection and try again.');
    this.code = code;
    this.status = status;
    this.isNoAnswer = code === undefined; // our API always sends a code
    // Validation errors send a list of fields. Other errors may send an object.
    this.details = details;
    this.fields = Object.fromEntries((Array.isArray(details) ? details : []).map((d) => [d.path, d.message]));
  }
}

const WAKE_MS = 100_000;
const RETRY_MS = 3000;

/**
 * Loads data, and waits for a sleeping server. Free hosting stops the server when
 * nobody visits, and starting it again takes about a minute. Until then the answer
 * is missing or is not ours. A real answer, even an error, ends the wait at once.
 */
export async function apiWhenAwake(path, { signal } = {}) {
  const giveUpAt = Date.now() + WAKE_MS;
  for (;;) {
    try {
      return await api(path, { signal });
    } catch (err) {
      if (signal?.aborted || !err.isNoAnswer || Date.now() > giveUpAt) throw err;
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      signal?.throwIfAborted();
    }
  }
}

/**
 * Retries when no reply arrives or the server is busy. Every try sends the same
 * key, so if an earlier one did succeed, the server repeats that answer.
 */
export async function apiOnce(path, { body = {}, queuePass } = {}) {
  const idempotencyKey = crypto.randomUUID();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await api(path, { method: 'POST', body, idempotencyKey, queuePass });
    } catch (err) {
      const worthRetrying = err.isNoAnswer || err.status >= 500;
      if (!worthRetrying || attempt === 3) throw err;
      await new Promise((resolve) => setTimeout(resolve, attempt * 700));
    }
  }
}

/**
 * @param {string} path for example "/events"
 * @param {{ method?: string, body?: unknown, signal?: AbortSignal, idempotencyKey?: string, queuePass?: string }} [options]
 */
export async function api(path, { method = 'GET', body, signal, idempotencyKey, queuePass } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  if (queuePass) headers['queue-pass'] = queuePass;
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      signal,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new RequestError();
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new RequestError(data?.error, res.status);
  return data;
}

import { useCallback, useEffect, useState } from 'react';
import { apiWhenAwake } from './api.js';

/**
 * Loads data, and optionally reloads it every pollMs while the tab is visible.
 * @param {string | null} path null skips loading
 */
export function useApi(path, { pollMs } = {}) {
  const [result, setResult] = useState({ path: null, data: null, error: null });
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    if (!path) return undefined;
    const controller = new AbortController();
    let timer;
    async function load() {
      if (!document.hidden) {
        try {
          const data = await apiWhenAwake(path, { signal: controller.signal });
          setResult({ path, data, error: null });
        } catch (error) {
          if (controller.signal.aborted) return;
          // Keep showing the last good data if a later refresh fails.
          setResult((old) => (old.path === path && old.data ? old : { path, data: null, error }));
        }
      }
      // The next request starts only after this one ends, so slow ones never pile up.
      if (pollMs && !controller.signal.aborted) timer = setTimeout(load, pollMs);
    }
    load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, pollMs, version]);

  const current = result.path === path;
  return { data: current ? result.data : null, error: current ? result.error : null, reload };
}

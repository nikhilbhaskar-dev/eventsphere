const MINUTE = 60_000;

/**
 * Runs a job every minute while there has been activity, and every 30 minutes
 * otherwise. Constant polling would keep the Neon database awake all month and
 * use up its free hours.
 * @param {() => Promise<number>} job returns how much work it found
 */
export function createJobRunner(job, { busyMs = MINUTE, idleMs = 30 * MINUTE, stayBusyMs = 15 * MINUTE } = {}) {
  let timer;
  let busyUntil = 0;
  let running = null;
  let runAgain = false;
  let stopped = false;

  function schedule(ms) {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(run, ms);
  }
  function run() {
    if (running) {
      runAgain = true;
      return;
    }
    running = job()
      .then((found) => {
        if (found > 0) busyUntil = Date.now() + stayBusyMs;
      })
      .catch((err) => {
        console.error('Background job failed:', err.message);
        busyUntil = Date.now() + stayBusyMs; // work is waiting, so try again soon
      })
      .finally(() => {
        running = null;
        if (runAgain) {
          runAgain = false;
          schedule(0);
        } else {
          schedule(Date.now() < busyUntil ? busyMs : idleMs);
        }
      });
  }
  return {
    /** Something happened, so run now and keep checking for a while. */
    wake() {
      busyUntil = Date.now() + stayBusyMs;
      if (running) runAgain = true;
      else schedule(0);
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await running;
    },
  };
}

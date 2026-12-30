// Runs inside k6, not Node. Started by run.js.
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';

const { SCENARIO, API, EVENT, FIRST_SEAT, SEATS, BUYERS, RUN } = __ENV;
const unexpected = new Rate('unexpected');
const won = new Counter('won');
const holdTime = new Trend('hold_time', true);

const steady = { executor: 'constant-vus', vus: 50, duration: __ENV.DURATION || '8s', gracefulStop: '2s' };
const once = { executor: 'shared-iterations', vus: 50, iterations: 5000, maxDuration: '60s' };
// Real people do not wait for each other, so these arrive at a fixed rate even if the API is slow.
const arriving = (rate, exec) => ({
  executor: 'constant-arrival-rate', rate, duration: '10s', preAllocatedVUs: 100, maxVUs: 400, gracefulStop: '5s', exec,
});
export const options = {
  scenarios: SCENARIO === 'sale'
    ? { watch: arriving(600, 'map'), buy: arriving(100, 'book') } // 1,200 people watching, 100 bookings a second
    : { [SCENARIO]: { ...{ map: steady, line: steady, book: once, fight: once }[SCENARIO], exec: SCENARIO } },
  discardResponseBodies: true,
  summaryTrendStats: ['med', 'p(95)', 'p(99)', 'max'],
};

const n = () => exec.scenario.iterationInTest;
const headers = (buyer) => ({
  cookie: `session=load-${buyer % BUYERS}`, origin: 'http://load.test', 'content-type': 'application/json',
});
function expectStatus(res, ...allowed) {
  unexpected.add(!allowed.includes(res.status));
}

/** Watching the live seat map. Browsers repeat this every 2 seconds. */
export function map() {
  expectStatus(http.get(`${API}/events/${EVENT}/seats`), 200);
}
/** Asking for a place in the waiting room. Browsers repeat this every 3 seconds. */
export function line() {
  expectStatus(http.post(`${API}/events/${EVENT}/queue`, '{}', { headers: headers(n()) }), 200);
}
function hold(seat) {
  const res = http.post(`${API}/events/${EVENT}/holds`, JSON.stringify({ seatIds: [seat] }), {
    headers: { ...headers(n()), 'idempotency-key': `load-${RUN}-${n()}` },
  });
  holdTime.add(res.timings.duration);
  if (res.status === 201) won.add(1);
  return res;
}
/** Every buyer wants a different seat, so every request is a full booking. */
export function book() {
  expectStatus(hold(Number(FIRST_SEAT) + (n() % SEATS)), 201);
}
/** Everyone wants the same 10 seats. */
export function fight() {
  expectStatus(hold(Number(FIRST_SEAT) + (n() % 10)), 201, 409);
}

export function handleSummary({ metrics, state }) {
  const time = metrics.http_req_duration.values;
  return {
    stdout: JSON.stringify({
      requests: metrics.http_reqs.values.count,
      perSecond: metrics.http_reqs.values.count / (state.testRunDurationMs / 1000),
      p50: time.med, p95: time['p(95)'], p99: time['p(99)'], max: time.max,
      holdP50: metrics.hold_time ? metrics.hold_time.values.med : 0,
      holdP95: metrics.hold_time ? metrics.hold_time.values['p(95)'] : 0,
      neverSent: metrics.dropped_iterations ? metrics.dropped_iterations.values.count : 0,
      unexpectedPercent: metrics.unexpected.values.rate * 100,
      won: metrics.won ? metrics.won.values.count : 0,
      kbPerReply: metrics.data_received.values.count / metrics.http_reqs.values.count / 1024,
    }),
  };
}

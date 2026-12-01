// src/scenarios.js
const VALID_CUSTOMER_IDS = [123, 567, 392, 731];
const INVALID_CUSTOMER_IDS = [999, 998, 997, 0, -1];

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// Deterministic per-run pin: hash the runSeed (or use iteration 0) to pick one valid id.
function pinnedCustomerId(runSeed) {
  if (!runSeed) return VALID_CUSTOMER_IDS[0];
  // simple djb2 hash
  let h = 5381;
  for (let i = 0; i < runSeed.length; i++) h = ((h << 5) + h + runSeed.charCodeAt(i)) | 0;
  return VALID_CUSTOMER_IDS[Math.abs(h) % VALID_CUSTOMER_IDS.length];
}

export const scenarios = {
  baseline: {
    id: 'baseline',
    name: 'Normal Operations',
    description: 'Steady, fully healthy traffic — the calm baseline every other scenario contrasts against (sets tg.clean so hotrod skips its synthetic delay + flake)',
    mode: 'sustained',
    // `clean: true` instructs the runner to set OTel baggage `tg.clean=1`,
    // which the patched hotrod reads to skip its 300ms MySQL delay,
    // 1-in-5 Redis flake, and route calc delay. Other scenarios omit it
    // so their stories (queueing, contention, etc.) stay intact.
    clean: true,
    defaults: { sustained: { rps: 2, duration: 'forever', delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  error_storm: {
    id: 'error_storm',
    name: 'Unregistered Rider Surge',
    description: 'A wave of ride requests for closed/unknown accounts — customer lookups 500 and the trace points straight at the failing operation',
    mode: 'sustained',
    defaults: { sustained: { rps: 5, duration: 'forever', delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(INVALID_CUSTOMER_IDS) }),
  },

  flaky_downstream: {
    id: 'flaky_downstream',
    name: 'Flaky Driver-Location Service',
    description: 'The driver-location cache times out ~1-in-5 and retries — requests still succeed, so the trace shows handled errors rather than a failed trace',
    mode: 'sustained',
    defaults: { sustained: { rps: 3, duration: 'forever', delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  black_friday: {
    id: 'black_friday',
    name: 'Corporate Fleet Surge',
    description: 'One corporate account books many rides at once — concurrent lookups serialize on its customer-record lock, and the trace shows the queue wait',
    mode: 'burst',
    defaults: { burst: { count: 10, concurrency: 10, delay: 0, errorRate: 0 } },
    nextCall: (_iter, opts = {}) => ({ customerId: pinnedCustomerId(opts.runSeed) }),
  },

  route_saturation: {
    id: 'route_saturation',
    name: 'Rush-Hour Routing Overload',
    description: 'A demand spike floods the routing engine — customer lookups are kept fast (tg.fast_customer) so the route worker pool is the visible bottleneck',
    mode: 'burst',
    // Skip the upstream customer mutex so concurrency reaches the route fan-out
    // pool and *it* becomes the bottleneck (otherwise the customer lock dominates).
    fastCustomer: true,
    defaults: { burst: { count: 30, concurrency: 30, delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  mixed_load: {
    id: 'mixed_load',
    name: 'Production Traffic',
    description: 'A typical production day — ~85% healthy, ~10% failed lookups, the rest slow',
    mode: 'sustained',
    defaults: { sustained: { rps: 5, duration: 'forever', delay: 0, errorRate: 0 } },
    nextCall: () => {
      const r = Math.random();
      if (r < 0.85) return { customerId: pickRandom(VALID_CUSTOMER_IDS) };       // healthy
      if (r < 0.95) return { customerId: pickRandom(INVALID_CUSTOMER_IDS) };     // error
      return { customerId: pickRandom(VALID_CUSTOMER_IDS) };                     // saturation slot — valid id, distinguished by load shape upstream
    },
  },

  cascading_failure: {
    id: 'cascading_failure',
    name: 'Flash-Sale Meltdown',
    description: 'A flash-sale ramp (1→50 rps) overwhelms the customer database until it fails — the outage cascades up to every dispatch',
    mode: 'ramp',
    // Simulate the customer DB falling over under the spike: every lookup fails
    // and the error propagates customer -> frontend dispatch (a visible cascade).
    cascade: true,
    defaults: { ramp: { baseRps: 1, maxRps: 50, rampDuration: 60, delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  error_zoo: {
    id: 'error_zoo',
    name: 'The Error Zoo',
    description: 'Every failure mode on rotation — 404s, DB outage and query timeouts, lock contention, redis flakes, corrupt driver records, missing drivers, and route-pool exhaustion',
    mode: 'sustained',
    // One shared stream that draws a different fault (or none) per request, so
    // an exceptions dashboard fills with many types from a single scenario.
    // Per-request flags travel as W3C baggage and are promoted to span
    // attributes by the collector/hotrod baggage processor.
    defaults: { sustained: { rps: 4, duration: 'forever', delay: 0, errorRate: 0 } },
    nextCall: () => {
      const valid = () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) });
      const r = Math.random();
      if (r < 0.12) return { customerId: pickRandom(INVALID_CUSTOMER_IDS) };         // CustomerNotFoundError
      if (r < 0.24) return { ...valid(), baggage: { 'chaos.db_timeout': '1' } };     // DatabaseQueryTimeoutError
      if (r < 0.36) return { ...valid(), baggage: { 'chaos.lock_timeout': '1' } };   // LockAcquisitionTimeoutError
      if (r < 0.48) return { ...valid(), baggage: { 'tg.cascade': '1' } };           // DatabaseUnavailableError
      if (r < 0.60) return { ...valid(), baggage: { 'chaos.driver_corrupt': '1' } }; // DriverProfileCorruptError
      if (r < 0.72) return { ...valid(), baggage: { 'chaos.no_drivers': '1' } };     // NoDriversAvailableError
      if (r < 0.84) return { ...valid(), baggage: { 'chaos.pool_exhausted': '1' } }; // WorkerPoolExhaustedError
      return valid();                                                                // healthy (may still hit RedisTimeoutError)
    },
  },
};

export const SCENARIO_IDS = Object.keys(scenarios);

export function getScenario(id) {
  const s = scenarios[id];
  if (!s) throw new Error(`unknown scenario: ${id}`);
  return s;
}

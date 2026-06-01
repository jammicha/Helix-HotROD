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
    name: 'baseline',
    description: 'Steady, fully healthy traffic — sets tg.clean baggage so hotrod skips its synthetic delay + flake',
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
    name: 'error-storm',
    description: 'Unknown customer IDs → 500s',
    mode: 'sustained',
    defaults: { sustained: { rps: 5, duration: 'forever', delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(INVALID_CUSTOMER_IDS) }),
  },

  flaky_downstream: {
    id: 'flaky_downstream',
    name: 'flaky-downstream',
    description: 'Surfaces Redis 1-in-5 timeout via sustained load',
    mode: 'sustained',
    defaults: { sustained: { rps: 3, duration: 'forever', delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  black_friday: {
    id: 'black_friday',
    name: 'black-friday',
    description: 'MySQL mutex queueing on one customer',
    mode: 'burst',
    defaults: { burst: { count: 10, concurrency: 10, delay: 0, errorRate: 0 } },
    nextCall: (_iter, opts = {}) => ({ customerId: pinnedCustomerId(opts.runSeed) }),
  },

  route_saturation: {
    id: 'route_saturation',
    name: 'route-saturation',
    description: 'Starves the route worker pool',
    mode: 'burst',
    defaults: { burst: { count: 30, concurrency: 30, delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  mixed_load: {
    id: 'mixed_load',
    name: 'mixed-load',
    description: 'Ambient demo traffic, 85/10/5',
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
    name: 'cascading-failure',
    description: 'Ramps 1 → 50 over 60s',
    mode: 'ramp',
    defaults: { ramp: { baseRps: 1, maxRps: 50, rampDuration: 60, delay: 0, errorRate: 0 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },
};

export const SCENARIO_IDS = Object.keys(scenarios);

export function getScenario(id) {
  const s = scenarios[id];
  if (!s) throw new Error(`unknown scenario: ${id}`);
  return s;
}

# Hotrod Traffic Generator Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Node 20 service (`traffic-gen`) that runs in the `jaeger-hotrod` docker-compose project, exposes a single-page UI for firing curated traffic patterns into hotrod, and emits its own OTel traces so each run is end-to-end traceable.

**Architecture:** Single container, Node 20 + Express, vanilla JS UI + Pico.css (no build step). OTel SDK auto-instruments outbound HTTP and propagates `traceparent` to hotrod. Scenarios are config objects driven by a shared runner with `p-limit` for concurrency and a global in-flight cap. SSE pushes live status to the UI.

**Tech Stack:** Node 20, Express 4, `@opentelemetry/sdk-node`, `@opentelemetry/instrumentation-http`, `p-limit`, `ulid`, Vitest, Pico.css (CDN).

**Spec:** [`docs/superpowers/specs/2026-05-22-traffic-generator-design.md`](../specs/2026-05-22-traffic-generator-design.md)

**Working directory for all commands:** `/Users/jammicha/dev/jaeger-hotrod`

---

## File map

```
traffic-gen/
├── Dockerfile
├── .dockerignore
├── package.json
├── vitest.config.js
├── src/
│   ├── index.js          ← Express + OTel bootstrap, route wiring, static serve
│   ├── scenarios.js      ← catalog (the table in spec §4)
│   ├── tracker.js        ← in-flight counter + cap + history ring buffer + scenario state map
│   ├── otel.js           ← SDK init, span helpers, run_id minting, 5-min rollover
│   ├── runner.js         ← engine: burst / sustained / ramp + stop + hotrod-unreachable
│   ├── sse.js            ← coalesced SSE broadcaster (≥100ms)
│   └── public/
│       ├── index.html
│       ├── app.js
│       └── style.css
└── test/
    ├── scenarios.test.js
    ├── tracker.test.js
    ├── runner.test.js
    └── helpers/mock-hotrod.js
```

Also modified at the repo root:
- `docker-compose.yml` — add `traffic-gen` service
- `.gitignore` — add `node_modules/`, `.superpowers/`

---

## Task 1: Bootstrap repo + scaffold traffic-gen

**Files:**
- Create: `.gitignore`
- Create: `traffic-gen/package.json`
- Create: `traffic-gen/Dockerfile`
- Create: `traffic-gen/.dockerignore`
- Create: `traffic-gen/src/index.js` (minimal placeholder)
- Create: `traffic-gen/src/public/index.html` (placeholder)

- [ ] **Step 1: Init git repo if missing**

```bash
cd /Users/jammicha/dev/jaeger-hotrod
git rev-parse --git-dir 2>/dev/null || git init
```

Expected: either prints `.git` (already a repo) or initializes a new one.

- [ ] **Step 2: Create `.gitignore`**

```
node_modules/
.superpowers/
.DS_Store
```

- [ ] **Step 3: Create `traffic-gen/package.json`**

```json
{
  "name": "traffic-gen",
  "version": "0.1.0",
  "type": "module",
  "main": "src/index.js",
  "scripts": {
    "start": "node --enable-source-maps src/index.js",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@opentelemetry/api": "^1.9.0",
    "@opentelemetry/auto-instrumentations-node": "^0.50.0",
    "@opentelemetry/exporter-trace-otlp-http": "^0.55.0",
    "@opentelemetry/resources": "^1.28.0",
    "@opentelemetry/sdk-node": "^0.55.0",
    "@opentelemetry/semantic-conventions": "^1.28.0",
    "express": "^4.21.0",
    "p-limit": "^6.1.0",
    "ulid": "^2.3.0"
  },
  "devDependencies": {
    "vitest": "^2.1.0"
  }
}
```

- [ ] **Step 4: Create `traffic-gen/Dockerfile`**

```dockerfile
FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY src ./src

ENV NODE_ENV=production
EXPOSE 8080

CMD ["node", "--enable-source-maps", "src/index.js"]
```

- [ ] **Step 5: Create `traffic-gen/.dockerignore`**

```
node_modules
test
*.test.js
.git
```

- [ ] **Step 6: Create minimal `traffic-gen/src/index.js` (placeholder so the container boots)**

```javascript
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 8080);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.listen(PORT, () => {
  console.log(`traffic-gen listening on :${PORT}`);
});
```

- [ ] **Step 7: Create placeholder `traffic-gen/src/public/index.html`**

```html
<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Hotrod Traffic Generator</title></head>
<body><p>Bootstrap placeholder — UI coming.</p></body></html>
```

- [ ] **Step 8: Install deps locally so tests can run**

```bash
cd /Users/jammicha/dev/jaeger-hotrod/traffic-gen && npm install
```

Expected: `node_modules/` created, no errors.

- [ ] **Step 9: Commit**

```bash
cd /Users/jammicha/dev/jaeger-hotrod
git add .gitignore traffic-gen/
git commit -m "scaffold: traffic-gen container with placeholder Express"
```

---

## Task 2: Add traffic-gen to docker-compose and verify it boots

**Files:**
- Modify: `docker-compose.yml`

- [ ] **Step 1: Read the current docker-compose.yml** to know exact insertion point

```bash
cat docker-compose.yml
```

- [ ] **Step 2: Append the `traffic-gen` service** below the `hotrod` service block (above the `networks:` section)

The new block (insert as a sibling of `hotrod`, `jaeger`, `otel-collector`):

```yaml
  traffic-gen:
    build: ./traffic-gen
    ports:
      - "8086:8080"
    environment:
      - HOTROD_URL=http://hotrod:8080
      - OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
      - OTEL_SERVICE_NAME=traffic-generator
      - MAX_IN_FLIGHT=100
    volumes:
      - ./traffic-gen/src:/app/src:ro
    networks:
      - jaeger-example
    depends_on:
      - hotrod
      - otel-collector
```

- [ ] **Step 3: Bring up the stack**

```bash
docker compose up -d --build traffic-gen
```

Expected: `traffic-gen` container starts. `docker ps` should show it listening on `0.0.0.0:8086->8080/tcp`.

- [ ] **Step 4: Verify health**

```bash
curl -sS http://localhost:8086/api/health
```

Expected: `{"status":"ok"}`

- [ ] **Step 5: Verify static UI placeholder loads**

```bash
curl -sS http://localhost:8086/ | head -1
```

Expected: `<!DOCTYPE html>`

- [ ] **Step 6: Commit**

```bash
git add docker-compose.yml
git commit -m "compose: add traffic-gen service on host port 8086"
```

---

## Task 3: Set up Vitest

**Files:**
- Create: `traffic-gen/vitest.config.js`
- Create: `traffic-gen/test/smoke.test.js`

- [ ] **Step 1: Create `vitest.config.js`**

```javascript
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: false,
    environment: 'node',
    include: ['test/**/*.test.js'],
  },
});
```

- [ ] **Step 2: Write a smoke test** to confirm the harness works

```javascript
// test/smoke.test.js
import { test, expect } from 'vitest';

test('vitest is wired up', () => {
  expect(1 + 1).toBe(2);
});
```

- [ ] **Step 3: Run tests**

```bash
cd /Users/jammicha/dev/jaeger-hotrod/traffic-gen && npm test
```

Expected: `1 passed (1)`

- [ ] **Step 4: Commit**

```bash
git add traffic-gen/vitest.config.js traffic-gen/test/
git commit -m "test: vitest harness with smoke test"
```

---

## Task 4: Scenarios catalog (TDD)

**Files:**
- Create: `traffic-gen/src/scenarios.js`
- Create: `traffic-gen/test/scenarios.test.js`

- [ ] **Step 1: Write the failing tests** for the catalog shape and `nextCall` behavior

```javascript
// test/scenarios.test.js
import { test, expect, describe } from 'vitest';
import { scenarios, getScenario, SCENARIO_IDS } from '../src/scenarios.js';

const VALID_IDS = [123, 567, 392, 731];

describe('scenarios catalog', () => {
  test('exports all 7 scenarios from spec §4', () => {
    expect(SCENARIO_IDS).toEqual([
      'happy_path',
      'error_storm',
      'flaky_downstream',
      'black_friday',
      'route_saturation',
      'mixed_load',
      'cascading_failure',
    ]);
  });

  test('every scenario has required shape', () => {
    for (const id of SCENARIO_IDS) {
      const s = getScenario(id);
      expect(s.id).toBe(id);
      expect(typeof s.name).toBe('string');
      expect(typeof s.description).toBe('string');
      expect(['burst', 'sustained', 'ramp']).toContain(s.mode);
      expect(typeof s.defaults).toBe('object');
      expect(typeof s.nextCall).toBe('function');
    }
  });

  test('getScenario throws on unknown id', () => {
    expect(() => getScenario('nope')).toThrow(/unknown scenario/i);
  });
});

describe('nextCall — customer-id strategy', () => {
  test('happy_path returns only valid customer ids', () => {
    const s = getScenario('happy_path');
    for (let i = 0; i < 50; i++) {
      expect(VALID_IDS).toContain(s.nextCall(i).customerId);
    }
  });

  test('error_storm returns only invalid ids', () => {
    const s = getScenario('error_storm');
    for (let i = 0; i < 50; i++) {
      expect(VALID_IDS).not.toContain(s.nextCall(i).customerId);
    }
  });

  test('flaky_downstream returns valid ids (same pool as happy_path)', () => {
    const s = getScenario('flaky_downstream');
    for (let i = 0; i < 50; i++) {
      expect(VALID_IDS).toContain(s.nextCall(i).customerId);
    }
  });

  test('black_friday pins to ONE customer id for the whole run', () => {
    const s = getScenario('black_friday');
    const first = s.nextCall(0, { runSeed: 'abc' }).customerId;
    for (let i = 0; i < 20; i++) {
      expect(s.nextCall(i, { runSeed: 'abc' }).customerId).toBe(first);
    }
    expect(VALID_IDS).toContain(first);
  });

  test('route_saturation varies the customer id', () => {
    const s = getScenario('route_saturation');
    const seen = new Set();
    for (let i = 0; i < 50; i++) seen.add(s.nextCall(i).customerId);
    // varied = more than one distinct id seen across 50 iterations
    expect(seen.size).toBeGreaterThan(1);
    for (const id of seen) expect(VALID_IDS).toContain(id);
  });

  test('mixed_load weighted: ~85% valid, ~10% invalid, ~5% saturation pool', () => {
    const s = getScenario('mixed_load');
    let valid = 0, invalid = 0;
    for (let i = 0; i < 2000; i++) {
      const id = s.nextCall(i).customerId;
      if (VALID_IDS.includes(id)) valid++; else invalid++;
    }
    // 85% + 5% = 90% valid; allow ±5pp slack
    expect(valid / 2000).toBeGreaterThan(0.85);
    expect(valid / 2000).toBeLessThan(0.95);
    expect(invalid / 2000).toBeGreaterThan(0.05);
    expect(invalid / 2000).toBeLessThan(0.15);
  });

  test('cascading_failure uses varied valid ids', () => {
    const s = getScenario('cascading_failure');
    const seen = new Set();
    for (let i = 0; i < 50; i++) {
      const id = s.nextCall(i).customerId;
      expect(VALID_IDS).toContain(id);
      seen.add(id);
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});

describe('defaults', () => {
  test('happy_path has burst defaults', () => {
    expect(getScenario('happy_path').defaults.burst).toEqual({ count: 10, concurrency: 5 });
  });

  test('black_friday burst defaults: high concurrency, single customer', () => {
    expect(getScenario('black_friday').defaults.burst).toEqual({ count: 10, concurrency: 10 });
  });

  test('route_saturation burst defaults: high concurrency, count >= 30', () => {
    const d = getScenario('route_saturation').defaults.burst;
    expect(d.count).toBeGreaterThanOrEqual(30);
    expect(d.concurrency).toBeGreaterThanOrEqual(30);
  });

  test('cascading_failure ramp defaults', () => {
    const d = getScenario('cascading_failure').defaults.ramp;
    expect(d.baseRps).toBe(1);
    expect(d.maxRps).toBe(50);
    expect(d.rampDuration).toBe(60);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd /Users/jammicha/dev/jaeger-hotrod/traffic-gen && npm test
```

Expected: all `scenarios` tests fail with "Cannot find module '../src/scenarios.js'".

- [ ] **Step 3: Implement `src/scenarios.js`**

```javascript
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
  happy_path: {
    id: 'happy_path',
    name: 'happy-path',
    description: 'Clean trace baseline',
    mode: 'burst',
    defaults: { burst: { count: 10, concurrency: 5 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  error_storm: {
    id: 'error_storm',
    name: 'error-storm',
    description: 'Unknown customer IDs → 500s',
    mode: 'sustained',
    defaults: { sustained: { rps: 5, duration: 'forever' } },
    nextCall: () => ({ customerId: pickRandom(INVALID_CUSTOMER_IDS) }),
  },

  flaky_downstream: {
    id: 'flaky_downstream',
    name: 'flaky-downstream',
    description: 'Surfaces Redis 1-in-5 timeout via sustained load',
    mode: 'sustained',
    defaults: { sustained: { rps: 3, duration: 'forever' } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  black_friday: {
    id: 'black_friday',
    name: 'black-friday',
    description: 'MySQL mutex queueing on one customer',
    mode: 'burst',
    defaults: { burst: { count: 10, concurrency: 10 } },
    nextCall: (_iter, opts = {}) => ({ customerId: pinnedCustomerId(opts.runSeed) }),
  },

  route_saturation: {
    id: 'route_saturation',
    name: 'route-saturation',
    description: 'Starves the route worker pool',
    mode: 'burst',
    defaults: { burst: { count: 30, concurrency: 30 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },

  mixed_load: {
    id: 'mixed_load',
    name: 'mixed-load',
    description: 'Ambient demo traffic, 85/10/5',
    mode: 'sustained',
    defaults: { sustained: { rps: 5, duration: 'forever' } },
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
    defaults: { ramp: { baseRps: 1, maxRps: 50, rampDuration: 60 } },
    nextCall: () => ({ customerId: pickRandom(VALID_CUSTOMER_IDS) }),
  },
};

export const SCENARIO_IDS = Object.keys(scenarios);

export function getScenario(id) {
  const s = scenarios[id];
  if (!s) throw new Error(`unknown scenario: ${id}`);
  return s;
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
npm test
```

Expected: all tests in `scenarios.test.js` pass.

- [ ] **Step 5: Commit**

```bash
cd /Users/jammicha/dev/jaeger-hotrod
git add traffic-gen/src/scenarios.js traffic-gen/test/scenarios.test.js
git commit -m "feat(scenarios): catalog of 7 scenarios with TDD"
```

---

## Task 5: Tracker — in-flight counter, cap, history, scenario state (TDD)

**Files:**
- Create: `traffic-gen/src/tracker.js`
- Create: `traffic-gen/test/tracker.test.js`

- [ ] **Step 1: Write the failing tests**

```javascript
// test/tracker.test.js
import { test, expect, describe, beforeEach } from 'vitest';
import { createTracker } from '../src/tracker.js';

describe('tracker — in-flight cap', () => {
  let t;
  beforeEach(() => { t = createTracker({ maxInFlight: 5 }); });

  test('starts at 0', () => {
    expect(t.inFlight()).toBe(0);
  });

  test('reserve increments and returns true when room', () => {
    expect(t.reserve(3)).toBe(true);
    expect(t.inFlight()).toBe(3);
  });

  test('reserve refuses when it would exceed cap', () => {
    t.reserve(4);
    expect(t.reserve(2)).toBe(false);
    expect(t.inFlight()).toBe(4); // unchanged
  });

  test('release decrements and floors at 0', () => {
    t.reserve(3);
    t.release(2);
    expect(t.inFlight()).toBe(1);
    t.release(5);
    expect(t.inFlight()).toBe(0);
  });

  test('canReserve(n) returns whether n would fit without mutating', () => {
    t.reserve(3);
    expect(t.canReserve(2)).toBe(true);
    expect(t.canReserve(3)).toBe(false);
    expect(t.inFlight()).toBe(3);
  });
});

describe('tracker — scenario state', () => {
  let t;
  beforeEach(() => { t = createTracker({ maxInFlight: 100 }); });

  test('isActive defaults to false', () => {
    expect(t.isActive('happy_path')).toBe(false);
  });

  test('markStart / markStop flip the flag', () => {
    t.markStart('error_storm', { runId: '01HXX', mode: 'sustained' });
    expect(t.isActive('error_storm')).toBe(true);
    expect(t.scenarioState('error_storm').runId).toBe('01HXX');
    t.markStop('error_storm');
    expect(t.isActive('error_storm')).toBe(false);
  });

  test('all() returns map of every known scenario state', () => {
    t.markStart('a', { runId: '1', mode: 'sustained' });
    t.markStart('b', { runId: '2', mode: 'burst' });
    const state = t.all();
    expect(state.a.active).toBe(true);
    expect(state.b.active).toBe(true);
  });
});

describe('tracker — history ring buffer', () => {
  let t;
  beforeEach(() => { t = createTracker({ maxInFlight: 100, historyLimit: 5 }); });

  test('records runs in order', () => {
    t.recordRun({ runId: '1', scenarioId: 'happy_path' });
    t.recordRun({ runId: '2', scenarioId: 'error_storm' });
    expect(t.history().map((r) => r.runId)).toEqual(['1', '2']);
  });

  test('evicts oldest beyond limit', () => {
    for (let i = 1; i <= 7; i++) t.recordRun({ runId: String(i), scenarioId: 'happy_path' });
    expect(t.history().map((r) => r.runId)).toEqual(['3', '4', '5', '6', '7']);
  });

  test('historyFor filters by scenarioId', () => {
    t.recordRun({ runId: '1', scenarioId: 'happy_path' });
    t.recordRun({ runId: '2', scenarioId: 'error_storm' });
    t.recordRun({ runId: '3', scenarioId: 'happy_path' });
    expect(t.historyFor('happy_path').map((r) => r.runId)).toEqual(['1', '3']);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npm test
```

Expected: `tracker.test.js` fails with "Cannot find module".

- [ ] **Step 3: Implement `src/tracker.js`**

```javascript
// src/tracker.js
export function createTracker({ maxInFlight, historyLimit = 20 } = {}) {
  if (!Number.isFinite(maxInFlight) || maxInFlight <= 0) {
    throw new Error('maxInFlight must be a positive number');
  }

  let inFlight = 0;
  const scenarioState = new Map(); // id -> { active, runId, mode, startedAt, sent, errors }
  const history = []; // [{ runId, scenarioId, startedAt, endedAt }]

  return {
    // cap
    inFlight: () => inFlight,
    canReserve: (n) => inFlight + n <= maxInFlight,
    reserve: (n) => {
      if (inFlight + n > maxInFlight) return false;
      inFlight += n;
      return true;
    },
    release: (n) => {
      inFlight = Math.max(0, inFlight - n);
    },
    maxInFlight: () => maxInFlight,

    // scenario state
    isActive: (id) => Boolean(scenarioState.get(id)?.active),
    markStart: (id, { runId, mode }) => {
      scenarioState.set(id, {
        active: true,
        runId,
        mode,
        startedAt: new Date().toISOString(),
        sent: 0,
        errors: 0,
      });
    },
    markStop: (id) => {
      const cur = scenarioState.get(id);
      if (cur) scenarioState.set(id, { ...cur, active: false });
    },
    incrementSent: (id) => {
      const cur = scenarioState.get(id);
      if (cur) cur.sent += 1;
    },
    incrementErrors: (id) => {
      const cur = scenarioState.get(id);
      if (cur) cur.errors += 1;
    },
    scenarioState: (id) => scenarioState.get(id),
    all: () => Object.fromEntries(scenarioState),

    // history
    recordRun: (entry) => {
      history.push({ ...entry });
      while (history.length > historyLimit) history.shift();
    },
    history: () => [...history],
    historyFor: (scenarioId) => history.filter((r) => r.scenarioId === scenarioId),
  };
}
```

- [ ] **Step 4: Run tests**

```bash
npm test
```

Expected: all `tracker.test.js` tests pass.

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/tracker.js traffic-gen/test/tracker.test.js
git commit -m "feat(tracker): in-flight counter, scenario state, history ring buffer"
```

---

## Task 6: OTel initialization + span helpers

**Files:**
- Create: `traffic-gen/src/otel.js`

> No TDD on the SDK init itself (too much I/O to mock cleanly). Tested indirectly via runner tests (Task 8+) which use the span helpers.

- [ ] **Step 1: Implement `src/otel.js`**

```javascript
// src/otel.js
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { trace, context, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { ulid } from 'ulid';

const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || 'traffic-generator';
const SERVICE_VERSION = '0.1.0';

export function startOtel() {
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: SERVICE_NAME,
      [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
      'deployment.environment': 'local',
    }),
    traceExporter: new OTLPTraceExporter({
      url: `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318'}/v1/traces`,
    }),
    instrumentations: [getNodeAutoInstrumentations({
      // we don't need filesystem spans cluttering everything
      '@opentelemetry/instrumentation-fs': { enabled: false },
    })],
  });
  sdk.start();
  return sdk;
}

const tracer = trace.getTracer('traffic-generator');

export function mintRunId() {
  return ulid();
}

/**
 * Open a scenario root span. Caller MUST call .end() when the run completes.
 */
export function startScenarioRoot(scenarioId, { mode, runId, params }) {
  const span = tracer.startSpan(`scenario.${scenarioId}`, {
    kind: SpanKind.INTERNAL,
    attributes: {
      'scenario.id': scenarioId,
      'scenario.mode': mode,
      'scenario.run_id': runId,
      ...flattenParams(params),
    },
  });
  return span;
}

/**
 * Run `fn` inside an `scenario.iteration` child of `rootSpan`.
 * Sets traceparent context for outbound HTTP propagation.
 */
export async function withIteration(rootSpan, { iteration, targetCustomerId }, fn) {
  const ctx = trace.setSpan(context.active(), rootSpan);
  const child = tracer.startSpan('scenario.iteration', {
    kind: SpanKind.INTERNAL,
    attributes: {
      'scenario.iteration': iteration,
      'scenario.target_customer_id': targetCustomerId,
    },
  }, ctx);
  const childCtx = trace.setSpan(ctx, child);
  try {
    const result = await context.with(childCtx, fn, undefined, child);
    return result;
  } catch (err) {
    child.recordException(err);
    child.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
    throw err;
  } finally {
    child.end();
  }
}

export function recordRefusedSafetyCap(rootSpan) {
  rootSpan.addEvent('request.refused_safety_cap');
}

export function endScenarioRoot(rootSpan, reason = 'completed') {
  rootSpan.addEvent(`scenario.${reason}`);
  rootSpan.end();
}

function flattenParams(params = {}) {
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    if (v == null) continue;
    out[`scenario.params.${k}`] = typeof v === 'object' ? JSON.stringify(v) : v;
  }
  return out;
}

export { trace as _trace, context as _context }; // exposed for tests if needed
```

- [ ] **Step 2: Wire OTel init into `src/index.js`** — call `startOtel()` BEFORE importing Express (so auto-instrumentation patches `http`)

```javascript
// src/index.js
import { startOtel } from './otel.js';
startOtel(); // must come before any other import that uses http

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 8080);

app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.listen(PORT, () => {
  console.log(`traffic-gen listening on :${PORT}`);
});
```

- [ ] **Step 3: Rebuild and bring up the container**

```bash
cd /Users/jammicha/dev/jaeger-hotrod && docker compose up -d --build traffic-gen
```

- [ ] **Step 4: Hit /api/health and verify a span appeared in the collector log**

```bash
curl -sS http://localhost:8086/api/health
docker logs jaeger-hotrod-otel-collector-1 --tail 20 | grep -i traffic-generator || echo "no spans yet (may take ~10s)"
sleep 12 && docker logs jaeger-hotrod-otel-collector-1 --tail 30 | grep -i traffic-generator
```

Expected: collector log shows the `traffic-generator` service name in a Traces batch.

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/otel.js traffic-gen/src/index.js
git commit -m "feat(otel): SDK init + scenario span helpers"
```

---

## Task 7: Mock hotrod helper for runner tests

**Files:**
- Create: `traffic-gen/test/helpers/mock-hotrod.js`

- [ ] **Step 1: Implement the helper**

```javascript
// test/helpers/mock-hotrod.js
import http from 'node:http';

/**
 * Start a tiny mock that mimics hotrod's /dispatch behavior:
 *   - GET /dispatch?customer=<id>
 *   - valid customer ids return 200 with { Driver, ETA }
 *   - invalid ids return 500
 *   - request handling time configurable per-instance (default 0)
 *
 * Returns { url, requests, close, setLatency }.
 *   - requests: array of { url, query, headers } recorded per call
 *   - setLatency(ms): future calls wait this long before responding
 */
export async function startMockHotrod({ valid = [123, 567, 392, 731] } = {}) {
  const requests = [];
  let latencyMs = 0;
  let forceFail = false;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const entry = {
      url: req.url,
      pathname: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
    };
    requests.push(entry);

    const respond = () => {
      if (forceFail) {
        res.destroy(); // simulate ECONNRESET-ish
        return;
      }
      if (url.pathname !== '/dispatch') {
        res.writeHead(404).end('not found');
        return;
      }
      const customer = Number(url.searchParams.get('customer'));
      if (!valid.includes(customer)) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'customer not found' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ Driver: 'TEST-1A', ETA: 120000000000 }));
    };

    if (latencyMs > 0) setTimeout(respond, latencyMs);
    else respond();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    setLatency: (ms) => { latencyMs = ms; },
    setForceFail: (v) => { forceFail = v; },
    close: () => new Promise((r) => server.close(r)),
  };
}
```

- [ ] **Step 2: Quick assertion that the helper works** — add a tiny test

```javascript
// inside test/helpers/mock-hotrod.test.js (new file)
import { test, expect } from 'vitest';
import { startMockHotrod } from './mock-hotrod.js';

test('mock hotrod returns 200 for valid customer, 500 for invalid', async () => {
  const hr = await startMockHotrod();
  try {
    const ok = await fetch(`${hr.url}/dispatch?customer=123`);
    expect(ok.status).toBe(200);

    const bad = await fetch(`${hr.url}/dispatch?customer=999`);
    expect(bad.status).toBe(500);

    expect(hr.requests).toHaveLength(2);
    expect(hr.requests[0].query.customer).toBe('123');
  } finally {
    await hr.close();
  }
});
```

- [ ] **Step 3: Run tests**

```bash
npm test
```

Expected: the new mock-hotrod test passes.

- [ ] **Step 4: Commit**

```bash
git add traffic-gen/test/helpers/
git commit -m "test: mock hotrod helper for runner tests"
```

---

## Task 8: Runner — burst mode (TDD)

**Files:**
- Create: `traffic-gen/src/runner.js`
- Create: `traffic-gen/test/runner.test.js`

- [ ] **Step 1: Write the failing tests** for burst behavior

```javascript
// test/runner.test.js
import { test, expect, describe, beforeEach, afterEach } from 'vitest';
import { createRunner } from '../src/runner.js';
import { createTracker } from '../src/tracker.js';
import { getScenario } from '../src/scenarios.js';
import { startMockHotrod } from './helpers/mock-hotrod.js';

describe('runner — burst mode', () => {
  let hr, tracker, runner;

  beforeEach(async () => {
    hr = await startMockHotrod();
    tracker = createTracker({ maxInFlight: 100 });
    runner = createRunner({ tracker, hotrodUrl: hr.url });
  });

  afterEach(async () => { await hr.close(); });

  test('happy_path fires the configured count of requests', async () => {
    const result = await runner.run(getScenario('happy_path'), { count: 7, concurrency: 7 });
    expect(result.status).toBe('completed');
    expect(hr.requests).toHaveLength(7);
    expect(hr.requests.every((r) => r.pathname === '/dispatch')).toBe(true);
    expect(hr.requests.every((r) => [123, 567, 392, 731].includes(Number(r.query.customer)))).toBe(true);
  });

  test('respects concurrency cap via p-limit', async () => {
    hr.setLatency(40); // each request takes 40ms
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    const observed = [];
    const peek = setInterval(() => observed.push(tracker.inFlight()), 5);
    await runner.run(getScenario('happy_path'), { count: 10, concurrency: 3 });
    clearInterval(peek);
    // at no point should more than 3 be in flight at once
    expect(Math.max(...observed)).toBeLessThanOrEqual(3);
  });

  test('refuses to start when burst would exceed cap', async () => {
    const tracker = createTracker({ maxInFlight: 5 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    // pre-reserve 4 to leave only 1 slot
    tracker.reserve(4);
    const result = await runner.run(getScenario('happy_path'), { count: 3, concurrency: 3 });
    expect(result.status).toBe('cap_exceeded');
    expect(hr.requests).toHaveLength(0);
    tracker.release(4);
  });

  test('releases in-flight slots after completion', async () => {
    await runner.run(getScenario('happy_path'), { count: 5, concurrency: 5 });
    expect(tracker.inFlight()).toBe(0);
  });

  test('records to history and updates scenario state', async () => {
    const result = await runner.run(getScenario('happy_path'), { count: 3, concurrency: 3 });
    const hist = tracker.history();
    expect(hist).toHaveLength(1);
    expect(hist[0].scenarioId).toBe('happy_path');
    expect(hist[0].runId).toBe(result.runId);
    expect(hist[0].endedAt).toBeTruthy();
  });

  test('black_friday burst pins all calls to the same customer id', async () => {
    await runner.run(getScenario('black_friday'), { count: 5, concurrency: 5 });
    const seen = new Set(hr.requests.map((r) => r.query.customer));
    expect(seen.size).toBe(1);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npm test
```

Expected: `runner.test.js` fails — module not found.

- [ ] **Step 3: Implement `src/runner.js`** (burst mode only for now — sustained/ramp added in next tasks)

```javascript
// src/runner.js
import pLimit from 'p-limit';
import {
  mintRunId,
  startScenarioRoot,
  withIteration,
  endScenarioRoot,
} from './otel.js';

export function createRunner({ tracker, hotrodUrl }) {
  if (!tracker) throw new Error('tracker is required');
  if (!hotrodUrl) throw new Error('hotrodUrl is required');

  const activeAborts = new Map(); // scenarioId -> AbortController

  async function fireOne({ rootSpan, iteration, customerId, scenarioId }) {
    tracker.incrementSent(scenarioId);
    return withIteration(rootSpan, { iteration, targetCustomerId: customerId }, async () => {
      const res = await fetch(`${hotrodUrl}/dispatch?customer=${customerId}`);
      if (!res.ok) tracker.incrementErrors(scenarioId);
      // drain body to free the socket
      try { await res.text(); } catch { /* ignore */ }
      return { status: res.status };
    });
  }

  async function runBurst(scenario, params) {
    const count = Number(params.count ?? scenario.defaults.burst?.count ?? 10);
    const concurrency = Number(params.concurrency ?? scenario.defaults.burst?.concurrency ?? 5);

    if (!tracker.reserve(count)) {
      return { status: 'cap_exceeded', runId: null, reason: `would exceed in-flight cap (currently ${tracker.inFlight()}/${tracker.maxInFlight()})` };
    }

    const runId = mintRunId();
    const startedAt = new Date().toISOString();
    tracker.markStart(scenario.id, { runId, mode: 'burst' });

    const rootSpan = startScenarioRoot(scenario.id, {
      mode: 'burst',
      runId,
      params: { count, concurrency, ...params },
    });

    const limit = pLimit(concurrency);
    const tasks = [];
    for (let i = 0; i < count; i++) {
      const { customerId } = scenario.nextCall(i, { runSeed: runId });
      tasks.push(limit(() => fireOne({ rootSpan, iteration: i, customerId, scenarioId: scenario.id })
        .catch(() => { tracker.incrementErrors(scenario.id); })
        .finally(() => tracker.release(1))));
    }
    await Promise.all(tasks);

    endScenarioRoot(rootSpan, 'completed');
    tracker.markStop(scenario.id);

    const endedAt = new Date().toISOString();
    tracker.recordRun({ runId, scenarioId: scenario.id, startedAt, endedAt });

    return { status: 'completed', runId };
  }

  return {
    async run(scenario, params = {}) {
      if (scenario.mode === 'burst') return runBurst(scenario, params);
      throw new Error(`mode not implemented yet: ${scenario.mode}`);
    },
    activeAborts, // exposed for stop() in later tasks
  };
}
```

- [ ] **Step 4: Run tests**

```bash
npm test
```

Expected: all `runner — burst mode` tests pass.

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/runner.js traffic-gen/test/runner.test.js
git commit -m "feat(runner): burst mode with cap enforcement"
```

---

## Task 9: Runner — sustained mode + stop (TDD)

**Files:**
- Modify: `traffic-gen/src/runner.js`
- Modify: `traffic-gen/test/runner.test.js`

- [ ] **Step 1: Add the failing tests** for sustained mode

Append to `test/runner.test.js`:

```javascript
describe('runner — sustained mode', () => {
  let hr, tracker, runner;

  beforeEach(async () => {
    hr = await startMockHotrod();
    tracker = createTracker({ maxInFlight: 100 });
    runner = createRunner({ tracker, hotrodUrl: hr.url });
  });

  afterEach(async () => { await hr.close(); });

  test('fires at approximately the configured rps', async () => {
    const result = await runner.run(getScenario('error_storm'), { rps: 20, duration: 0.5 });
    expect(result.status).toBe('started'); // sustained returns immediately
    // wait for it to run
    await new Promise((r) => setTimeout(r, 600));
    // expect ~10 requests (20 rps × 0.5s), allow generous slack for timer jitter
    expect(hr.requests.length).toBeGreaterThanOrEqual(6);
    expect(hr.requests.length).toBeLessThanOrEqual(14);
  });

  test('stop() cancels a sustained scenario', async () => {
    const result = await runner.run(getScenario('error_storm'), { rps: 100, duration: 'forever' });
    await new Promise((r) => setTimeout(r, 80));
    const before = hr.requests.length;
    runner.stop('error_storm');
    await new Promise((r) => setTimeout(r, 120));
    const after = hr.requests.length;
    // after stop, growth should be small (in-flight settle) but not match a continued rate
    expect(after - before).toBeLessThan(10);
    expect(tracker.isActive('error_storm')).toBe(false);
  });

  test('skips ticks when in-flight cap is reached', async () => {
    hr.setLatency(200); // each request slow so cap fills
    const tracker = createTracker({ maxInFlight: 3 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    runner.run(getScenario('error_storm'), { rps: 50, duration: 0.3 });
    await new Promise((r) => setTimeout(r, 350));
    // with cap of 3 and 200ms-latency requests, only ~3-5 should have been fired
    expect(hr.requests.length).toBeLessThanOrEqual(8);
  });

  test('stop() on a not-running scenario is a no-op', () => {
    expect(() => runner.stop('happy_path')).not.toThrow();
  });
});
```

- [ ] **Step 2: Run tests to verify the sustained tests fail**

```bash
npm test
```

Expected: sustained tests fail with `mode not implemented yet: sustained`.

- [ ] **Step 3: Add sustained implementation** to `src/runner.js`

Replace the bottom of `createRunner` (the `return` block) with:

```javascript
  function runSustained(scenario, params) {
    const rps = Number(params.rps ?? scenario.defaults.sustained?.rps ?? 1);
    const duration = params.duration ?? scenario.defaults.sustained?.duration ?? 'forever';
    return startSustainedLike(scenario, { rps, duration, modeLabel: 'sustained', getRpsAt: () => rps });
  }

  function startSustainedLike(scenario, { rps, duration, modeLabel, getRpsAt }) {
    if (activeAborts.has(scenario.id)) {
      return { status: 'already_running', runId: tracker.scenarioState(scenario.id)?.runId };
    }
    const runId = mintRunId();
    const startedAt = new Date().toISOString();
    tracker.markStart(scenario.id, { runId, mode: modeLabel });

    const rootSpan = startScenarioRoot(scenario.id, { mode: modeLabel, runId, params: { rps, duration } });
    const ctrl = new AbortController();
    activeAborts.set(scenario.id, ctrl);

    let iteration = 0;
    const tickStart = Date.now();

    const tick = async () => {
      if (ctrl.signal.aborted) return;
      const currentRps = getRpsAt(Date.now() - tickStart);
      if (currentRps <= 0) return scheduleNext();
      if (!tracker.canReserve(1)) {
        rootSpan.addEvent('request.refused_safety_cap');
        return scheduleNext();
      }
      tracker.reserve(1);
      const { customerId } = scenario.nextCall(iteration++, { runSeed: runId });
      fireOne({ rootSpan, iteration, customerId, scenarioId: scenario.id })
        .catch(() => { tracker.incrementErrors(scenario.id); })
        .finally(() => tracker.release(1));
      scheduleNext();
    };

    function scheduleNext() {
      if (ctrl.signal.aborted) return;
      const currentRps = getRpsAt(Date.now() - tickStart);
      const intervalMs = currentRps > 0 ? 1000 / currentRps : 1000;
      const timer = setTimeout(tick, intervalMs);
      ctrl.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    }

    // duration timeout
    if (duration !== 'forever') {
      const ms = Number(duration) * 1000;
      const stopTimer = setTimeout(() => ctrl.abort(), ms);
      ctrl.signal.addEventListener('abort', () => clearTimeout(stopTimer), { once: true });
    }

    // cleanup on abort
    ctrl.signal.addEventListener('abort', () => {
      activeAborts.delete(scenario.id);
      tracker.markStop(scenario.id);
      const endedAt = new Date().toISOString();
      tracker.recordRun({ runId, scenarioId: scenario.id, startedAt, endedAt });
      endScenarioRoot(rootSpan, 'stopped');
    }, { once: true });

    scheduleNext();
    return { status: 'started', runId };
  }

  return {
    async run(scenario, params = {}) {
      if (scenario.mode === 'burst') return runBurst(scenario, params);
      if (scenario.mode === 'sustained') return runSustained(scenario, params);
      throw new Error(`mode not implemented yet: ${scenario.mode}`);
    },
    stop(scenarioId) {
      const ctrl = activeAborts.get(scenarioId);
      if (!ctrl) return { status: 'not_running' };
      ctrl.abort();
      return { status: 'stopped' };
    },
    stopAll() {
      const ids = [...activeAborts.keys()];
      for (const id of ids) activeAborts.get(id)?.abort();
      return { stopped: ids.length };
    },
    activeIds: () => [...activeAborts.keys()],
  };
}
```

- [ ] **Step 4: Run tests**

```bash
npm test
```

Expected: all runner tests pass (burst + sustained).

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/runner.js traffic-gen/test/runner.test.js
git commit -m "feat(runner): sustained mode with stop + cap skipping"
```

---

## Task 10: Runner — ramp mode (TDD)

**Files:**
- Modify: `traffic-gen/src/runner.js`
- Modify: `traffic-gen/test/runner.test.js`

- [ ] **Step 1: Add the failing tests**

Append to `test/runner.test.js`:

```javascript
describe('runner — ramp mode', () => {
  let hr, tracker, runner;
  beforeEach(async () => {
    hr = await startMockHotrod();
    tracker = createTracker({ maxInFlight: 200 });
    runner = createRunner({ tracker, hotrodUrl: hr.url });
  });
  afterEach(async () => { await hr.close(); });

  test('fires more requests in the second half of the ramp than the first', async () => {
    runner.run(getScenario('cascading_failure'), { baseRps: 5, maxRps: 50, rampDuration: 0.6 });
    await new Promise((r) => setTimeout(r, 350));
    const halfway = hr.requests.length;
    await new Promise((r) => setTimeout(r, 350));
    const end = hr.requests.length;
    expect(end - halfway).toBeGreaterThan(halfway);
    runner.stop('cascading_failure');
  });

  test('stop() cancels a ramp', async () => {
    runner.run(getScenario('cascading_failure'), { baseRps: 10, maxRps: 100, rampDuration: 5 });
    await new Promise((r) => setTimeout(r, 60));
    runner.stop('cascading_failure');
    await new Promise((r) => setTimeout(r, 200));
    expect(tracker.isActive('cascading_failure')).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests** — ramp tests fail with `mode not implemented yet: ramp`

```bash
npm test
```

- [ ] **Step 3: Add ramp implementation** — extend `run()` and add helper

In `src/runner.js`, change the `run` switch to:

```javascript
    async run(scenario, params = {}) {
      if (scenario.mode === 'burst') return runBurst(scenario, params);
      if (scenario.mode === 'sustained') return runSustained(scenario, params);
      if (scenario.mode === 'ramp') return runRamp(scenario, params);
      throw new Error(`unknown mode: ${scenario.mode}`);
    },
```

And add this function near `runSustained`:

```javascript
  function runRamp(scenario, params) {
    const baseRps = Number(params.baseRps ?? scenario.defaults.ramp?.baseRps ?? 1);
    const maxRps = Number(params.maxRps ?? scenario.defaults.ramp?.maxRps ?? 50);
    const rampDuration = Number(params.rampDuration ?? scenario.defaults.ramp?.rampDuration ?? 60); // seconds
    const rampMs = rampDuration * 1000;
    const getRpsAt = (elapsedMs) => {
      const t = Math.min(1, elapsedMs / rampMs);
      return baseRps + t * (maxRps - baseRps);
    };
    return startSustainedLike(scenario, { rps: maxRps, duration: 'forever', modeLabel: 'ramp', getRpsAt });
  }
```

- [ ] **Step 4: Run tests**

```bash
npm test
```

Expected: all ramp tests pass.

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/runner.js traffic-gen/test/runner.test.js
git commit -m "feat(runner): ramp mode"
```

---

## Task 11: Runner — hotrod-unreachable detection (TDD)

**Files:**
- Modify: `traffic-gen/src/runner.js`
- Modify: `traffic-gen/test/runner.test.js`

- [ ] **Step 1: Add the failing test**

Append to `test/runner.test.js`:

```javascript
describe('runner — hotrod unreachable', () => {
  test('sustained self-stops after 3 consecutive failures', async () => {
    const hr = await startMockHotrod();
    hr.setForceFail(true);
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, unreachableThreshold: 3 });
    runner.run(getScenario('error_storm'), { rps: 30, duration: 'forever' });
    // give it time to accumulate failures
    await new Promise((r) => setTimeout(r, 500));
    expect(tracker.isActive('error_storm')).toBe(false);
    await hr.close();
  });

  test('counter resets on a success', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, unreachableThreshold: 3 });
    // 2 failures, then turn off forceFail, then a success → counter resets
    hr.setForceFail(true);
    runner.run(getScenario('error_storm'), { rps: 30, duration: 'forever' });
    await new Promise((r) => setTimeout(r, 100));
    hr.setForceFail(false);
    await new Promise((r) => setTimeout(r, 200));
    expect(tracker.isActive('error_storm')).toBe(true);
    runner.stop('error_storm');
    await hr.close();
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
npm test
```

Expected: the two `hotrod unreachable` tests fail (scenario doesn't self-stop).

- [ ] **Step 3: Extend `src/runner.js`** to track consecutive failures

Update `createRunner` signature to accept `unreachableThreshold`:

```javascript
export function createRunner({ tracker, hotrodUrl, unreachableThreshold = 3 }) {
```

Update `fireOne` to track consecutive failures and self-abort the scenario when threshold is reached. Replace the existing `fireOne` with:

```javascript
  const consecutiveFailures = new Map(); // scenarioId -> count

  async function fireOne({ rootSpan, iteration, customerId, scenarioId }) {
    tracker.incrementSent(scenarioId);
    return withIteration(rootSpan, { iteration, targetCustomerId: customerId }, async () => {
      let success = false;
      try {
        const res = await fetch(`${hotrodUrl}/dispatch?customer=${customerId}`);
        try { await res.text(); } catch { /* ignore */ }
        // hotrod returns 500 for invalid customer — that's still a "reachable" response
        success = true;
        if (!res.ok) tracker.incrementErrors(scenarioId);
        return { status: res.status };
      } catch (err) {
        // network failure — connection refused, reset, timeout
        tracker.incrementErrors(scenarioId);
        throw err;
      } finally {
        if (success) {
          consecutiveFailures.set(scenarioId, 0);
        } else {
          const next = (consecutiveFailures.get(scenarioId) || 0) + 1;
          consecutiveFailures.set(scenarioId, next);
          if (next >= unreachableThreshold) {
            const ctrl = activeAborts.get(scenarioId);
            if (ctrl) ctrl.abort();
          }
        }
      }
    });
  }
```

- [ ] **Step 4: Run tests**

```bash
npm test
```

Expected: all runner tests pass including the two unreachable cases.

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/runner.js traffic-gen/test/runner.test.js
git commit -m "feat(runner): self-stop on 3 consecutive hotrod failures"
```

---

## Task 12: Sustained root-span rollover at 5 minutes (TDD)

Spec §6 requires sustained scenarios that run longer than 5 minutes to close their root span and open a new one (fresh `run_id`) to avoid one giant 30-minute trace. This task adds the rollover.

**Files:**
- Modify: `traffic-gen/src/runner.js`
- Modify: `traffic-gen/src/otel.js`
- Modify: `traffic-gen/test/runner.test.js`

- [ ] **Step 1: Add the failing test**

Append to `test/runner.test.js`:

```javascript
describe('runner — sustained root-span rollover', () => {
  test('rolls over the root span after the configured wall-clock interval', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    // shrink rollover to 200ms so the test isn't slow
    const runner = createRunner({ tracker, hotrodUrl: hr.url, rolloverMs: 200 });
    const result = await runner.run(getScenario('error_storm'), { rps: 20, duration: 'forever' });
    const firstRunId = result.runId;
    await new Promise((r) => setTimeout(r, 500));
    const state = tracker.scenarioState('error_storm');
    expect(state.active).toBe(true);
    expect(state.runId).not.toBe(firstRunId); // a fresh run_id was minted
    runner.stop('error_storm');
    await hr.close();
  });

  test('rollover records the previous run in history and starts a new one', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, rolloverMs: 150 });
    const r1 = await runner.run(getScenario('error_storm'), { rps: 20, duration: 'forever' });
    await new Promise((r) => setTimeout(r, 400));
    runner.stop('error_storm');
    await new Promise((r) => setTimeout(r, 80));
    const hist = tracker.historyFor('error_storm');
    // expect at least 2 history entries: original run + rollover(s)
    expect(hist.length).toBeGreaterThanOrEqual(2);
    expect(hist.find((h) => h.runId === r1.runId)).toBeTruthy();
    await hr.close();
  });
});
```

- [ ] **Step 2: Run tests** to verify they fail

```bash
cd /Users/jammicha/dev/jaeger-hotrod/traffic-gen && npm test
```

Expected: the two rollover tests fail (current code doesn't roll over).

- [ ] **Step 3: Modify `startSustainedLike` in `src/runner.js`** to handle rollover

Update `createRunner` signature to accept `rolloverMs`:

```javascript
export function createRunner({ tracker, hotrodUrl, unreachableThreshold = 3, rolloverMs = 5 * 60 * 1000 }) {
```

Then change `startSustainedLike` to wrap the root span in a rollover loop. Replace the entire function body with:

```javascript
  function startSustainedLike(scenario, { rps, duration, modeLabel, getRpsAt }) {
    if (activeAborts.has(scenario.id)) {
      return { status: 'already_running', runId: tracker.scenarioState(scenario.id)?.runId };
    }
    const initialRunId = mintRunId();
    const startedAt = new Date().toISOString();
    const ctrl = new AbortController();
    activeAborts.set(scenario.id, ctrl);
    tracker.markStart(scenario.id, { runId: initialRunId, mode: modeLabel });

    let currentRoot = startScenarioRoot(scenario.id, { mode: modeLabel, runId: initialRunId, params: { rps, duration } });
    let currentRunId = initialRunId;
    let currentStartedAt = startedAt;
    let iteration = 0;
    const tickStart = Date.now();

    function rollover() {
      if (ctrl.signal.aborted) return;
      // close prior root, record run, mint new
      endScenarioRoot(currentRoot, 'completed');
      const endedAt = new Date().toISOString();
      tracker.recordRun({ runId: currentRunId, scenarioId: scenario.id, startedAt: currentStartedAt, endedAt });
      currentRunId = mintRunId();
      currentStartedAt = new Date().toISOString();
      tracker.markStart(scenario.id, { runId: currentRunId, mode: modeLabel });
      currentRoot = startScenarioRoot(scenario.id, { mode: modeLabel, runId: currentRunId, params: { rps, duration } });
      iteration = 0;
      scheduleRollover();
    }

    function scheduleRollover() {
      const t = setTimeout(rollover, rolloverMs);
      ctrl.signal.addEventListener('abort', () => clearTimeout(t), { once: true });
    }

    const tick = () => {
      if (ctrl.signal.aborted) return;
      const currentRps = getRpsAt(Date.now() - tickStart);
      if (currentRps <= 0) return scheduleNext();
      if (!tracker.canReserve(1)) {
        currentRoot.addEvent('request.refused_safety_cap');
        return scheduleNext();
      }
      tracker.reserve(1);
      const { customerId } = scenario.nextCall(iteration++, { runSeed: currentRunId });
      fireOne({ rootSpan: currentRoot, iteration, customerId, scenarioId: scenario.id })
        .catch(() => { tracker.incrementErrors(scenario.id); })
        .finally(() => tracker.release(1));
      scheduleNext();
    };

    function scheduleNext() {
      if (ctrl.signal.aborted) return;
      const currentRps = getRpsAt(Date.now() - tickStart);
      const intervalMs = currentRps > 0 ? 1000 / currentRps : 1000;
      const timer = setTimeout(tick, intervalMs);
      ctrl.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    }

    if (duration !== 'forever') {
      const ms = Number(duration) * 1000;
      const stopTimer = setTimeout(() => ctrl.abort(), ms);
      ctrl.signal.addEventListener('abort', () => clearTimeout(stopTimer), { once: true });
    }

    ctrl.signal.addEventListener('abort', () => {
      activeAborts.delete(scenario.id);
      tracker.markStop(scenario.id);
      endScenarioRoot(currentRoot, 'stopped');
      const endedAt = new Date().toISOString();
      tracker.recordRun({ runId: currentRunId, scenarioId: scenario.id, startedAt: currentStartedAt, endedAt });
    }, { once: true });

    scheduleNext();
    scheduleRollover();
    return { status: 'started', runId: initialRunId };
  }
```

- [ ] **Step 4: Run tests**

```bash
npm test
```

Expected: all runner tests pass, including the two new rollover tests, AND the prior sustained/ramp tests still pass.

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/runner.js traffic-gen/test/runner.test.js
git commit -m "feat(runner): sustained root-span rollover every 5 minutes"
```

---

## Task 13: Express REST endpoints

**Files:**
- Modify: `traffic-gen/src/index.js`

- [ ] **Step 1: Replace `src/index.js`** with the full server wiring

```javascript
// src/index.js
import { startOtel } from './otel.js';
startOtel(); // MUST be first

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios, SCENARIO_IDS, getScenario } from './scenarios.js';
import { createTracker } from './tracker.js';
import { createRunner } from './runner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOTROD_URL = process.env.HOTROD_URL || 'http://hotrod:8080';
const MAX_IN_FLIGHT = Number(process.env.MAX_IN_FLIGHT || 100);
const JAEGER_UI = process.env.JAEGER_UI || 'http://localhost:16686';

const tracker = createTracker({ maxInFlight: MAX_IN_FLIGHT });
const runner = createRunner({ tracker, hotrodUrl: HOTROD_URL });

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.get('/api/scenarios', (_req, res) => {
  res.json(SCENARIO_IDS.map((id) => {
    const s = scenarios[id];
    return { id: s.id, name: s.name, description: s.description, mode: s.mode, defaults: s.defaults };
  }));
});

app.post('/api/scenarios/:id/run', async (req, res) => {
  let scenario;
  try { scenario = getScenario(req.params.id); }
  catch (e) { return res.status(404).json({ error: e.message }); }

  try {
    const result = await runner.run(scenario, req.body || {});
    if (result.runId) result.jaeger_url = jaegerUrlFor(scenario.id);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/scenarios/:id/stop', (req, res) => {
  res.json(runner.stop(req.params.id));
});

app.post('/api/stop-all', (_req, res) => {
  res.json(runner.stopAll());
});

function jaegerUrlFor(scenarioId) {
  const lookback = '1h';
  return `${JAEGER_UI}/search?service=traffic-generator&tags=${encodeURIComponent(JSON.stringify({ 'scenario.id': scenarioId }))}&lookback=${lookback}`;
}

app.listen(PORT, () => console.log(`traffic-gen listening on :${PORT}`));

export { app, tracker, runner }; // for tests if needed
```

- [ ] **Step 2: Rebuild container and verify endpoints**

```bash
cd /Users/jammicha/dev/jaeger-hotrod && docker compose up -d --build traffic-gen
sleep 3
curl -sS http://localhost:8086/api/scenarios | head -200
```

Expected: JSON array of 7 scenarios.

- [ ] **Step 3: Fire a real burst end-to-end**

```bash
curl -sS -X POST -H 'content-type: application/json' \
  -d '{"count":5,"concurrency":5}' \
  http://localhost:8086/api/scenarios/happy_path/run
```

Expected: `{"status":"completed","runId":"...","jaeger_url":"..."}` and the trace appears in Jaeger UI within ~5s.

- [ ] **Step 4: Verify the trace tree in Jaeger**

```bash
sleep 5
curl -sS "http://localhost:16686/api/traces?service=traffic-generator&limit=5" | head -50
```

Expected: at least one trace with `traffic-generator` service.

- [ ] **Step 5: Commit**

```bash
git add traffic-gen/src/index.js
git commit -m "feat(api): REST endpoints for scenarios + stop"
```

---

## Task 14: SSE broadcaster (coalesced status stream)

**Files:**
- Create: `traffic-gen/src/sse.js`
- Modify: `traffic-gen/src/index.js`

- [ ] **Step 1: Implement `src/sse.js`**

```javascript
// src/sse.js
/**
 * Build the current status frame from tracker.
 * Coalesces broadcasts to ≥100ms intervals.
 */
export function createSseBroadcaster({ tracker, scenarios, coalesceMs = 100, jaegerUrlFor }) {
  const clients = new Set();
  let pending = false;
  let lastBroadcast = 0;

  function buildFrame() {
    const stateMap = tracker.all();
    const scenariosOut = {};
    for (const id of Object.keys(scenarios)) {
      const st = stateMap[id];
      scenariosOut[id] = st
        ? { active: st.active, mode: st.mode, run_id: st.runId, sent: st.sent, errors: st.errors, started_at: st.startedAt }
        : { active: false, mode: scenarios[id].mode };
    }
    return {
      in_flight: tracker.inFlight(),
      max_in_flight: tracker.maxInFlight(),
      scenarios: scenariosOut,
      // history: convert internal camelCase to snake_case per spec §8
      history: tracker.history().map((h) => ({
        run_id: h.runId,
        scenario_id: h.scenarioId,
        started_at: h.startedAt,
        ended_at: h.endedAt,
        jaeger_url: jaegerUrlFor(h.scenarioId),
      })),
    };
  }

  function send(client, frame) {
    client.write(`event: status\n`);
    client.write(`data: ${JSON.stringify(frame)}\n\n`);
  }

  function broadcastNow() {
    const frame = buildFrame();
    for (const c of clients) {
      try { send(c, frame); }
      catch { /* dropped — will be cleaned up on next write */ }
    }
    lastBroadcast = Date.now();
    pending = false;
  }

  return {
    addClient(req, res) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        'connection': 'keep-alive',
        'x-accel-buffering': 'no',
      });
      send(res, buildFrame()); // initial state
      clients.add(res);
      req.on('close', () => clients.delete(res));
    },
    schedule() {
      if (pending) return;
      const sinceLast = Date.now() - lastBroadcast;
      const wait = Math.max(0, coalesceMs - sinceLast);
      pending = true;
      setTimeout(broadcastNow, wait);
    },
  };
}
```

- [ ] **Step 2: Wire the SSE endpoint into `src/index.js`** and trigger broadcasts on state changes

Add the import and instantiation near the top of `index.js`:

```javascript
import { createSseBroadcaster } from './sse.js';

const sse = createSseBroadcaster({ tracker, scenarios, jaegerUrlFor });
```

Then wrap `tracker` to schedule broadcasts on mutations. Easiest: instrument the runner's `run`/`stop`/`stopAll` calls and also schedule periodically while anything is active.

Replace the three handlers and add a tick:

```javascript
app.get('/api/status', (req, res) => sse.addClient(req, res));

app.post('/api/scenarios/:id/run', async (req, res) => {
  let scenario;
  try { scenario = getScenario(req.params.id); }
  catch (e) { return res.status(404).json({ error: e.message }); }
  try {
    const result = await runner.run(scenario, req.body || {});
    if (result.runId) result.jaeger_url = jaegerUrlFor(scenario.id);
    sse.schedule();
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/scenarios/:id/stop', (req, res) => {
  const r = runner.stop(req.params.id);
  sse.schedule();
  res.json(r);
});

app.post('/api/stop-all', (_req, res) => {
  const r = runner.stopAll();
  sse.schedule();
  res.json(r);
});

// 1Hz heartbeat so live counters tick during sustained runs
setInterval(() => {
  if (runner.activeIds().length > 0) sse.schedule();
}, 1000);
```

- [ ] **Step 3: Rebuild container**

```bash
cd /Users/jammicha/dev/jaeger-hotrod && docker compose up -d --build traffic-gen
sleep 2
```

- [ ] **Step 4: Verify SSE delivers an initial frame**

```bash
timeout 2 curl -sN http://localhost:8086/api/status | head -10
```

Expected: `event: status\ndata: {"in_flight":0,...}` followed by newlines.

- [ ] **Step 5: Verify SSE pushes updates** when scenarios run

```bash
# In one shell:
timeout 5 curl -sN http://localhost:8086/api/status &
SUB=$!
sleep 1
curl -sS -X POST -H 'content-type: application/json' -d '{}' \
  http://localhost:8086/api/scenarios/happy_path/run > /dev/null
wait $SUB
```

Expected: at least 2 frames printed — initial + post-run.

- [ ] **Step 6: Commit**

```bash
git add traffic-gen/src/sse.js traffic-gen/src/index.js
git commit -m "feat(sse): coalesced status broadcaster"
```

---

## Task 15: UI — HTML skeleton + Pico.css + styles

**Files:**
- Modify: `traffic-gen/src/public/index.html`
- Create: `traffic-gen/src/public/style.css`

- [ ] **Step 1: Replace `public/index.html`** with the real skeleton

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Hotrod Traffic Generator</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@picocss/pico@2/css/pico.min.css">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="app-header">
    <div class="title">Hotrod Traffic Generator</div>
    <div class="meta">
      <span id="in-flight" class="in-flight">0 / 100 in flight</span>
      <a id="jaeger-link" href="http://localhost:16686" target="_blank" rel="noopener">Jaeger →</a>
      <button id="stop-all" type="button" class="danger">Stop all</button>
    </div>
  </header>

  <div id="banner" class="banner" hidden></div>

  <main>
    <table id="scenarios">
      <thead>
        <tr>
          <th>Scenario</th>
          <th>Active</th>
          <th>Mode</th>
          <th>Activity</th>
          <th>Last run</th>
        </tr>
      </thead>
      <tbody id="scenario-rows"></tbody>
    </table>
  </main>

  <aside id="drawer" class="drawer" hidden>
    <div class="drawer-header">
      <h3 id="drawer-title"></h3>
      <button id="drawer-close" type="button">×</button>
    </div>
    <div class="drawer-body">
      <h4>Knobs</h4>
      <form id="drawer-knobs"></form>
      <h4>Recent runs</h4>
      <ul id="drawer-history"></ul>
    </div>
  </aside>

  <script src="/app.js" type="module"></script>
</body>
</html>
```

- [ ] **Step 2: Write `public/style.css`**

```css
body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; color: #222; background: #fafafa; }

.app-header {
  display: flex; justify-content: space-between; align-items: center;
  padding: 14px 20px; background: #fff; border-bottom: 1px solid #e5e5e5;
}
.app-header .title { font-weight: 600; font-size: 15px; }
.app-header .meta { display: flex; gap: 14px; align-items: center; font-size: 12px; }
.in-flight { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: #666; }
.in-flight.warn { color: #b85c00; }
.in-flight.cap { color: #c33; font-weight: 600; }
button.danger { background: #fff; color: #900; border: 1px solid #fcc; padding: 4px 10px; font-size: 12px; border-radius: 4px; cursor: pointer; }

main { padding: 14px; }

table { width: 100%; border-collapse: collapse; font-size: 13px; background: #fff; }
thead th { text-align: left; padding: 10px 16px; font-size: 10px; letter-spacing: 0.06em; text-transform: uppercase; color: #999; font-weight: 600; border-bottom: 1px solid #eee; }
tbody td { padding: 12px 16px; border-bottom: 1px solid #f0f0f0; vertical-align: middle; }
tbody tr { cursor: pointer; transition: background 80ms; }
tbody tr:hover { background: #fafaff; }
tbody tr.active { background: #fafaff; }

.scenario-name a { color: #6645e8; text-decoration: none; font-weight: 500; }
.scenario-name a:hover { text-decoration: underline; }
.scenario-desc { color: #999; font-size: 11px; margin-top: 2px; }

.cell-active { display: flex; align-items: center; gap: 8px; min-width: 70px; }
.toggle { width: 36px; height: 18px; background: #e0e0e0; border-radius: 9px; position: relative; cursor: pointer; transition: background 120ms; border: none; padding: 0; }
.toggle::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; background: #fff; border-radius: 50%; box-shadow: 0 1px 2px rgba(0,0,0,0.2); transition: left 120ms; }
.toggle.on { background: #6645e8; }
.toggle.on::after { left: 20px; }
.pulse { width: 6px; height: 6px; background: #c33; border-radius: 50%; animation: pulse 1.4s ease-in-out infinite; }
@keyframes pulse { 0%,100% { opacity: 0.3; transform: scale(0.8); } 50% { opacity: 1; transform: scale(1.1); } }
.fire-btn { font-size: 11px; padding: 4px 12px; border: 1px solid #ccc; background: #fff; border-radius: 4px; cursor: pointer; }
.fire-btn:hover { border-color: #6645e8; color: #6645e8; }
.fire-btn[disabled] { opacity: 0.5; cursor: not-allowed; }

.cell-mode, .cell-activity, .cell-last { color: #666; }
.cell-activity .dim { color: #999; }

.banner { background: #fff3cd; color: #6b4f00; padding: 8px 20px; font-size: 12px; border-bottom: 1px solid #f5e0a0; }

/* Drawer */
.drawer {
  position: fixed; top: 0; right: 0; bottom: 0; width: 380px;
  background: #fff; box-shadow: -4px 0 16px rgba(0,0,0,0.08);
  display: flex; flex-direction: column;
}
.drawer-header { display: flex; justify-content: space-between; align-items: center; padding: 14px 18px; border-bottom: 1px solid #eee; }
.drawer-header h3 { margin: 0; font-size: 14px; }
#drawer-close { background: none; border: none; font-size: 22px; cursor: pointer; color: #888; line-height: 1; }
.drawer-body { padding: 16px 18px; overflow-y: auto; }
.drawer-body h4 { margin: 16px 0 8px; font-size: 12px; letter-spacing: 0.05em; text-transform: uppercase; color: #999; font-weight: 600; }
#drawer-knobs { display: grid; gap: 8px; }
#drawer-knobs label { display: grid; grid-template-columns: 1fr 100px; align-items: center; font-size: 12px; gap: 8px; }
#drawer-knobs input { font-size: 12px; padding: 4px 6px; border: 1px solid #ddd; border-radius: 3px; }
#drawer-history { list-style: none; padding: 0; margin: 0; }
#drawer-history li { font-size: 11px; color: #666; padding: 6px 0; border-bottom: 1px solid #f5f5f5; display: flex; justify-content: space-between; }
#drawer-history a { color: #6645e8; text-decoration: none; }
```

- [ ] **Step 3: Verify the page loads** (will still be unstyled-blank since app.js is missing)

```bash
curl -sS http://localhost:8086/ | head -5
```

Expected: HTML loads. Container has the bind-mounted `src`, no rebuild needed.

- [ ] **Step 4: Commit**

```bash
git add traffic-gen/src/public/index.html traffic-gen/src/public/style.css
git commit -m "ui: HTML skeleton + style (Pico.css base)"
```

---

## Task 16: UI — app.js (SSE subscription, rendering, controls, drawer, sort)

**Files:**
- Create: `traffic-gen/src/public/app.js`

- [ ] **Step 1: Implement `public/app.js`** in full

```javascript
// public/app.js
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let state = { scenarios: {}, in_flight: 0, max_in_flight: 100, history: [] };
let catalog = [];   // [{ id, name, description, mode, defaults }]
let openDrawerFor = null;

async function bootstrap() {
  catalog = await fetch('/api/scenarios').then((r) => r.json());
  renderTable();
  subscribeSSE();
  wireGlobalControls();
}

function subscribeSSE() {
  const es = new EventSource('/api/status');
  es.addEventListener('status', (e) => {
    state = JSON.parse(e.data);
    renderTable();
    renderHeader();
    if (openDrawerFor) renderDrawerHistory(openDrawerFor);
  });
  es.onerror = () => console.warn('SSE disconnected, browser will retry');
}

function wireGlobalControls() {
  $('#stop-all').addEventListener('click', async () => {
    await fetch('/api/stop-all', { method: 'POST' });
  });
  $('#drawer-close').addEventListener('click', closeDrawer);
}

function renderHeader() {
  const el = $('#in-flight');
  el.textContent = `${state.in_flight} / ${state.max_in_flight} in flight`;
  el.classList.toggle('warn', state.in_flight >= state.max_in_flight * 0.8 && state.in_flight < state.max_in_flight);
  el.classList.toggle('cap', state.in_flight >= state.max_in_flight);
}

function renderTable() {
  // sort: active scenarios first (preserving catalog order within each group)
  const sorted = [...catalog].sort((a, b) => {
    const aActive = state.scenarios?.[a.id]?.active ? 0 : 1;
    const bActive = state.scenarios?.[b.id]?.active ? 0 : 1;
    return aActive - bActive;
  });
  const tbody = $('#scenario-rows');
  tbody.innerHTML = '';
  for (const s of sorted) tbody.appendChild(renderRow(s));
  renderHeader();
}

function renderRow(s) {
  const st = state.scenarios?.[s.id] || { active: false, mode: s.mode };
  const tr = document.createElement('tr');
  tr.dataset.id = s.id;
  if (st.active) tr.classList.add('active');
  tr.innerHTML = `
    <td class="cell-name">
      <div class="scenario-name"><a href="${jaegerUrl(s.id)}" target="_blank" rel="noopener" data-stop>${escape(s.name)}</a></div>
      <div class="scenario-desc">${escape(s.description)}</div>
    </td>
    <td class="cell-active"></td>
    <td class="cell-mode">${escape(s.mode)}</td>
    <td class="cell-activity">${renderActivity(st)}</td>
    <td class="cell-last">${renderLast(s.id)}</td>
  `;
  // active cell
  const cellActive = tr.querySelector('.cell-active');
  if (s.mode === 'burst') {
    const btn = document.createElement('button');
    btn.className = 'fire-btn';
    btn.type = 'button';
    btn.textContent = 'Fire';
    btn.disabled = state.in_flight >= state.max_in_flight * 0.9;
    btn.addEventListener('click', (ev) => { ev.stopPropagation(); fireBurst(s.id); });
    cellActive.appendChild(btn);
  } else {
    const toggle = document.createElement('button');
    toggle.className = 'toggle' + (st.active ? ' on' : '');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(!!st.active));
    toggle.addEventListener('click', (ev) => { ev.stopPropagation(); st.active ? stopScenario(s.id) : startSustained(s.id); });
    cellActive.appendChild(toggle);
    if (st.active) {
      const pulse = document.createElement('span');
      pulse.className = 'pulse';
      cellActive.appendChild(pulse);
    }
  }
  // row click opens drawer (but ignore clicks on the action cell or the Jaeger link)
  tr.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-stop]')) return;
    if (ev.target.closest('.cell-active')) return;
    openDrawer(s);
  });
  return tr;
}

function renderActivity(st) {
  if (!st.active) return '<span class="dim">—</span>';
  return `<span>${st.sent || 0} sent · ${st.errors || 0} errors</span>`;
}

function renderLast(scenarioId) {
  const last = state.history.filter((h) => h.scenario_id === scenarioId).slice(-1)[0];
  if (!last) return '<span class="dim">—</span>';
  return relativeTime(last.ended_at || last.started_at);
}

function relativeTime(iso) {
  if (!iso) return 'now';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (diffMs < 5000) return 'now';
  if (diffMs < 60_000) return `${Math.round(diffMs / 1000)}s ago`;
  if (diffMs < 3_600_000) return `${Math.round(diffMs / 60_000)}m ago`;
  return `${Math.round(diffMs / 3_600_000)}h ago`;
}

async function fireBurst(id) {
  const knobs = drawerKnobs(id);
  const result = await postJson(`/api/scenarios/${id}/run`, knobs);
  if (result.status === 'cap_exceeded') showToast(result.reason || 'in-flight cap reached');
}

async function startSustained(id) {
  const knobs = drawerKnobs(id);
  await postJson(`/api/scenarios/${id}/run`, knobs);
}

async function stopScenario(id) {
  await fetch(`/api/scenarios/${id}/stop`, { method: 'POST' });
}

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return res.json();
}

function showToast(msg) {
  const el = $('#banner');
  el.textContent = msg;
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 4000);
}

function escape(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' })[c]); }

function jaegerUrl(scenarioId) {
  const tags = encodeURIComponent(JSON.stringify({ 'scenario.id': scenarioId }));
  return `http://localhost:16686/search?service=traffic-generator&tags=${tags}&lookback=1h`;
}

// Drawer
function openDrawer(s) {
  openDrawerFor = s;
  $('#drawer').hidden = false;
  $('#drawer-title').textContent = s.name;
  renderDrawerKnobs(s);
  renderDrawerHistory(s);
}

function closeDrawer() {
  openDrawerFor = null;
  $('#drawer').hidden = true;
}

function renderDrawerKnobs(s) {
  const form = $('#drawer-knobs');
  form.innerHTML = '';
  const fields = knobFieldsFor(s);
  for (const [k, v] of Object.entries(fields)) {
    const label = document.createElement('label');
    label.innerHTML = `<span>${k}</span><input name="${k}" value="${v}">`;
    form.appendChild(label);
  }
}

function knobFieldsFor(s) {
  if (s.mode === 'burst') return { count: s.defaults.burst?.count ?? 10, concurrency: s.defaults.burst?.concurrency ?? 5 };
  if (s.mode === 'sustained') return { rps: s.defaults.sustained?.rps ?? 1, duration: s.defaults.sustained?.duration ?? 'forever' };
  if (s.mode === 'ramp') return { baseRps: s.defaults.ramp?.baseRps ?? 1, maxRps: s.defaults.ramp?.maxRps ?? 50, rampDuration: s.defaults.ramp?.rampDuration ?? 60 };
  return {};
}

function drawerKnobs(id) {
  if (!openDrawerFor || openDrawerFor.id !== id) return {};
  const form = $('#drawer-knobs');
  const out = {};
  for (const input of form.querySelectorAll('input')) {
    const v = input.value;
    out[input.name] = isNaN(Number(v)) ? v : Number(v);
  }
  return out;
}

function renderDrawerHistory(s) {
  const ul = $('#drawer-history');
  ul.innerHTML = '';
  const items = state.history.filter((h) => h.scenario_id === s.id).slice(-5).reverse();
  if (items.length === 0) {
    ul.innerHTML = '<li class="dim">no runs yet</li>';
    return;
  }
  for (const it of items) {
    const li = document.createElement('li');
    li.innerHTML = `<span>${it.run_id.slice(-8)}</span><a href="${it.jaeger_url || jaegerUrl(s.id)}" target="_blank" rel="noopener">Jaeger →</a>`;
    ul.appendChild(li);
  }
}

bootstrap();
```

- [ ] **Step 2: Reload the page in a browser** (no rebuild — bind-mount)

```bash
open http://localhost:8086
```

- [ ] **Step 3: Manually verify**:
  - Header shows `0 / 100 in flight`
  - Table shows all 7 scenarios
  - Clicking `Fire` on `happy-path` triggers a run; `Activity` shows counts; row appears "active" briefly
  - Clicking toggle on `error-storm` starts a sustained run; pulse dot appears; toggle stays ON
  - Clicking the same toggle stops it; pulse disappears
  - Row click opens drawer with knobs and history
  - Clicking the scenario name link opens Jaeger UI in a new tab (won't have results if there are no traces, but URL should be correctly templated)

- [ ] **Step 4: Commit**

```bash
git add traffic-gen/src/public/app.js
git commit -m "ui: SSE-driven table, Fire/toggle controls, drawer, auto-sort"
```

---

## Task 17: End-to-end smoke test + README update

**Files:**
- Modify: `README.md` (or create if missing)

- [ ] **Step 1: Run the full smoke flow**

```bash
cd /Users/jammicha/dev/jaeger-hotrod
docker compose up -d
sleep 5
# fire each scenario type once
curl -sS -X POST http://localhost:8086/api/scenarios/happy_path/run | head -1
curl -sS -X POST http://localhost:8086/api/scenarios/black_friday/run | head -1
curl -sS -X POST http://localhost:8086/api/scenarios/error_storm/run | head -1
sleep 2
curl -sS -X POST http://localhost:8086/api/scenarios/error_storm/stop | head -1
sleep 5
# verify traces in Jaeger
curl -sS "http://localhost:16686/api/services" | grep -i traffic-generator
```

Expected: `traffic-generator` appears in Jaeger's service list, and each curl returns a JSON payload.

- [ ] **Step 2: Append a Traffic Generator section to the project's README.md** (create if missing)

```markdown
## Traffic Generator

A separate service at <http://localhost:8086> that fires curated traffic patterns at hotrod and emits its own OTel traces.

### Scenarios

| Scenario | Mode | Demonstrates |
|---|---|---|
| `happy_path` | burst | Clean baseline trace |
| `error_storm` | sustained | Error spans, 500 propagation |
| `flaky_downstream` | sustained | Built-in 1-in-5 Redis timeout |
| `black_friday` | burst | MySQL mutex queueing on one customer |
| `route_saturation` | burst | Route worker pool saturation |
| `mixed_load` | sustained | Ambient demo traffic |
| `cascading_failure` | ramp | Concurrency ramp 1 → 50 over 60s |

### Running

```bash
docker compose up -d
open http://localhost:8086
```

### Tests

```bash
cd traffic-gen && npm test
```

### Design docs

- Spec: [`docs/superpowers/specs/2026-05-22-traffic-generator-design.md`](docs/superpowers/specs/2026-05-22-traffic-generator-design.md)
- Implementation plan: [`docs/superpowers/plans/2026-05-22-traffic-generator.md`](docs/superpowers/plans/2026-05-22-traffic-generator.md)
```

- [ ] **Step 3: Final commit**

```bash
git add README.md
git commit -m "docs: traffic-gen README section"
```

- [ ] **Step 4: Verify all tests still pass**

```bash
cd traffic-gen && npm test
```

Expected: every test in `scenarios.test.js`, `tracker.test.js`, `runner.test.js`, and `helpers/mock-hotrod.test.js` passes.

---

## What's intentionally out of scope (per spec §11)

- Auth, persistence, custom scenario authoring via UI
- Run history beyond 20 in-memory entries
- Number-key keyboard shortcuts
- Auto-hide "Stop all" when nothing is running
- Browser-based E2E tests

These remain out of scope for v1 implementation. If a future iteration adds them, write a new spec.

# Enhanced Instrumentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Add 5 instrumentation enhancements to the traffic-gen service: baggage propagation, iteration span events, synthetic attributes, spanmetrics connector, OTel logs SDK.

**Architecture:** All changes within `traffic-gen/` (Node) and `otel-collector-config.yaml` (collector). No hotrod changes. Builds on the v1 implementation (commits `8ea3b31..b8e6672`).

**Tech Stack:** Adds `@opentelemetry/api-logs`, `@opentelemetry/sdk-logs`, `@opentelemetry/exporter-logs-otlp-http`. Uses existing OTel propagation/baggage APIs from `@opentelemetry/api`.

**Spec:** [`docs/superpowers/specs/2026-05-23-enhanced-instrumentation-design.md`](../specs/2026-05-23-enhanced-instrumentation-design.md)

**Working directory:** `/Users/jammicha/dev/jaeger-hotrod`

---

## Task 1: Baggage propagation (TDD)

**Files:**
- Modify: `traffic-gen/src/runner.js`
- Modify: `traffic-gen/src/otel.js` (extend `withIteration` to accept baggage)
- Modify: `traffic-gen/test/runner.test.js`

- [ ] **Step 1: Add failing tests** — append to `test/runner.test.js`:

```javascript
describe('runner — baggage propagation', () => {
  test('outbound fetch carries baggage with scenario.id, scenario.run_id, scenario.mode', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    const result = await runner.run(getScenario('happy_path'), { count: 1, concurrency: 1 });
    expect(hr.requests).toHaveLength(1);
    const baggageHeader = hr.requests[0].headers.baggage;
    expect(baggageHeader).toBeDefined();
    expect(baggageHeader).toContain('scenario.id=happy_path');
    expect(baggageHeader).toContain(`scenario.run_id=${result.runId}`);
    expect(baggageHeader).toContain('scenario.mode=burst');
    await hr.close();
  });

  test('sustained scenarios propagate mode=sustained in baggage', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    runner.run(getScenario('error_storm'), { rps: 20, duration: 0.3 });
    await new Promise((r) => setTimeout(r, 400));
    expect(hr.requests.length).toBeGreaterThan(0);
    expect(hr.requests[0].headers.baggage).toContain('scenario.mode=sustained');
    await hr.close();
  });
});
```

- [ ] **Step 2: Run tests** — `cd traffic-gen && npm test`. Expected: 2 new tests fail because no `baggage` header is set.

- [ ] **Step 3: Update `src/otel.js`** — extend `withIteration` to accept baggage entries. Replace the existing `withIteration` function with:

```javascript
import { trace, context, SpanKind, SpanStatusCode, propagation } from '@opentelemetry/api';

// ... rest of existing imports unchanged ...

/**
 * Run `fn` inside an `scenario.iteration` child of `rootSpan`.
 * Sets traceparent context for outbound HTTP propagation.
 * Optionally sets baggage entries that propagate via W3C baggage header.
 */
export async function withIteration(rootSpan, { iteration, targetCustomerId, baggageEntries }, fn) {
  const ctx = trace.setSpan(context.active(), rootSpan);
  const child = tracer.startSpan('scenario.iteration', {
    kind: SpanKind.INTERNAL,
    attributes: {
      'scenario.iteration': iteration,
      'scenario.target_customer_id': targetCustomerId,
    },
  }, ctx);
  let childCtx = trace.setSpan(ctx, child);
  if (baggageEntries && Object.keys(baggageEntries).length > 0) {
    const bagInput = {};
    for (const [k, v] of Object.entries(baggageEntries)) {
      bagInput[k] = { value: String(v) };
    }
    const baggage = propagation.createBaggage(bagInput);
    childCtx = propagation.setBaggage(childCtx, baggage);
  }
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
```

- [ ] **Step 4: Update `src/runner.js` `fireOne`** to pass baggage. The runner needs to know `scenarioId`, `runId`, `mode` for baggage. Currently `fireOne` accepts `{ rootSpan, iteration, customerId, scenarioId }`. Extend to also accept `runId` and `mode`, and pass them as baggage:

```javascript
async function fireOne({ rootSpan, iteration, customerId, scenarioId, runId, mode }) {
  tracker.incrementSent(scenarioId);
  const baggageEntries = {
    'scenario.id': scenarioId,
    'scenario.run_id': runId,
    'scenario.mode': mode,
  };
  return withIteration(rootSpan, { iteration, targetCustomerId: customerId, baggageEntries }, async () => {
    let success = false;
    try {
      const res = await fetch(`${hotrodUrl}/dispatch?customer=${customerId}`);
      try { await res.text(); } catch { /* ignore */ }
      success = true;
      if (!res.ok) tracker.incrementErrors(scenarioId);
      return { status: res.status };
    } catch (err) {
      tracker.incrementErrors(scenarioId);
      throw err;
    } finally {
      if (success) {
        consecutiveFailures.set(scenarioId, 0);
        tracker.clearError(scenarioId);
      } else {
        const next = (consecutiveFailures.get(scenarioId) || 0) + 1;
        consecutiveFailures.set(scenarioId, next);
        if (next >= unreachableThreshold) {
          tracker.setError(scenarioId, 'hotrod_unreachable');
          const ctrl = activeAborts.get(scenarioId);
          if (ctrl) ctrl.abort();
        }
      }
    }
  });
}
```

Then update the **3 callers** of `fireOne` (in `runBurst`, in `tick` for sustained, in `tick` for ramp — both use the same `tick` via `startSustainedLike`) to pass `runId` and `mode`:

- In `runBurst`: pass `runId` (already in scope) and `mode: 'burst'`
- In `startSustainedLike`'s `tick`: pass `runId: currentRunId` and `mode: modeLabel`

Concrete edits:

`runBurst` change `fireOne({ rootSpan, iteration: i, customerId, scenarioId: scenario.id })` to:

```javascript
fireOne({ rootSpan, iteration: i, customerId, scenarioId: scenario.id, runId, mode: 'burst' })
```

`tick` in `startSustainedLike` change `fireOne({ rootSpan: currentRoot, iteration, customerId, scenarioId: scenario.id })` to:

```javascript
fireOne({ rootSpan: currentRoot, iteration, customerId, scenarioId: scenario.id, runId: currentRunId, mode: modeLabel })
```

- [ ] **Step 5: Run tests** — `npm test`. Expected: all 48 tests pass (46 prior + 2 new baggage).

- [ ] **Step 6: Verify end-to-end** — rebuild container, fire a burst, check Jaeger for hotrod span attributes:

```bash
cd /Users/jammicha/dev/jaeger-hotrod && docker compose up -d --build traffic-gen
sleep 3
curl -sS -X POST -H 'content-type: application/json' -d '{}' http://localhost:8086/api/scenarios/black_friday/run
sleep 5
# Look at a recent trace and confirm scenario.id appears on hotrod spans
curl -sS "http://localhost:16686/api/traces?service=frontend&limit=1" | python3 -c "import json,sys; d=json.load(sys.stdin); print([span.get('tags',[]) for trace in d['data'] for span in trace['spans'] if span['operationName'].startswith('HTTP')][:1])" | grep scenario || echo 'WARNING: scenario.id not found on hotrod span — verify in Jaeger UI'
```

Expected: hotrod's frontend spans show `scenario.id`, `scenario.run_id`, `scenario.mode` as tags.

- [ ] **Step 7: Commit**

```bash
git add traffic-gen/src/runner.js traffic-gen/src/otel.js traffic-gen/test/runner.test.js
git commit -m "feat(otel): propagate scenario context to hotrod via baggage"
```

---

## Task 2: Iteration span events (TDD)

**Files:**
- Modify: `traffic-gen/src/runner.js`
- Modify: `traffic-gen/src/otel.js` (expose helper for adding events on iteration span)
- Modify: `traffic-gen/test/runner.test.js`

Approach: extend `withIteration` to invoke `fn` with the child span as its first argument so the caller can `addEvent` directly. (Per the Task 6 review note, `context.with(childCtx, fn, undefined, child)` already passes `child` as `fn`'s first arg — currently the runner ignores it.)

- [ ] **Step 1: Add failing test** — append to `test/runner.test.js`:

```javascript
import { trace as _trace } from '@opentelemetry/api';
import { NodeTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';

describe('runner — iteration span events', () => {
  test('iteration span has request.dispatched and response.received events', async () => {
    // capture spans via in-memory exporter
    const exporter = new InMemorySpanExporter();
    const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    provider.register();

    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    await runner.run(getScenario('happy_path'), { count: 1, concurrency: 1 });

    const spans = exporter.getFinishedSpans();
    const iterSpan = spans.find((s) => s.name === 'scenario.iteration');
    expect(iterSpan).toBeDefined();
    const eventNames = iterSpan.events.map((e) => e.name);
    expect(eventNames).toContain('request.dispatched');
    expect(eventNames).toContain('response.received');

    const respEvent = iterSpan.events.find((e) => e.name === 'response.received');
    expect(respEvent.attributes['http.status_code']).toBe(200);

    await hr.close();
    await provider.shutdown();
  });
});
```

NOTE: this test installs a real in-memory tracer provider. It will only work if the test file doesn't already have an active provider. Verify the existing OTel SDK isn't initialized during tests (it shouldn't be — `startOtel()` only runs from `index.js`, not test files).

- [ ] **Step 2: Run tests** — expected: new test fails because events aren't recorded.

- [ ] **Step 3: Update `src/otel.js` `withIteration`** to pass the child span to `fn`:

Change the call from:
```javascript
const result = await context.with(childCtx, fn, undefined, child);
```
(no change needed — `context.with` already passes `child` as `fn`'s first arg).

But to be explicit, update the JSDoc comment and ensure callers can rely on `fn(span)`:

```javascript
/**
 * Run `fn(iterSpan)` inside an `scenario.iteration` child of `rootSpan`.
 * `fn` receives the iteration span as its first argument so callers can addEvent.
 * Sets traceparent context for outbound HTTP propagation.
 * Optionally sets baggage entries that propagate via W3C baggage header.
 */
```

- [ ] **Step 4: Update `src/runner.js` `fireOne`** to use the iteration span argument and add events:

```javascript
return withIteration(rootSpan, { iteration, targetCustomerId: customerId, baggageEntries }, async (iterSpan) => {
  iterSpan.addEvent('request.enqueued');
  let success = false;
  try {
    iterSpan.addEvent('request.dispatched', { 'http.url': `/dispatch?customer=${customerId}` });
    const res = await fetch(`${hotrodUrl}/dispatch?customer=${customerId}`);
    try { await res.text(); } catch { /* ignore */ }
    success = true;
    iterSpan.addEvent('response.received', { 'http.status_code': res.status });
    if (!res.ok) tracker.incrementErrors(scenarioId);
    return { status: res.status };
  } catch (err) {
    // ... existing error handling unchanged
    tracker.incrementErrors(scenarioId);
    throw err;
  } finally {
    // ... existing finally unchanged (consecutiveFailures + lastError logic)
  }
});
```

- [ ] **Step 5: Run tests** — expected: all 49 tests pass.

- [ ] **Step 6: Commit**

```bash
git add traffic-gen/src/runner.js traffic-gen/src/otel.js traffic-gen/test/runner.test.js
git commit -m "feat(otel): iteration span events (enqueued/dispatched/received)"
```

---

## Task 3: Synthetic attributes (TDD)

**Files:**
- Create: `traffic-gen/src/synthetic.js`
- Create: `traffic-gen/test/synthetic.test.js`
- Modify: `traffic-gen/src/runner.js` (apply attrs to iteration span)
- Modify: `traffic-gen/src/otel.js` (`withIteration` accepts extra attributes to merge)

- [ ] **Step 1: Add failing tests** — `test/synthetic.test.js`:

```javascript
import { test, expect, describe } from 'vitest';
import { syntheticAttributes } from '../src/synthetic.js';

const VALID_TIERS = ['bronze', 'silver', 'gold'];
const VALID_REGIONS = ['us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1'];
const VALID_DEVICES = ['mobile', 'desktop', 'tablet'];

describe('syntheticAttributes', () => {
  test('returns the 4 expected keys', () => {
    const a = syntheticAttributes();
    expect(Object.keys(a).sort()).toEqual(['device.type', 'geo.region', 'session.id', 'user.tier']);
  });

  test('user.tier is one of the valid values', () => {
    for (let i = 0; i < 100; i++) {
      expect(VALID_TIERS).toContain(syntheticAttributes()['user.tier']);
    }
  });

  test('geo.region is one of the valid values', () => {
    for (let i = 0; i < 100; i++) {
      expect(VALID_REGIONS).toContain(syntheticAttributes()['geo.region']);
    }
  });

  test('device.type is one of the valid values', () => {
    for (let i = 0; i < 100; i++) {
      expect(VALID_DEVICES).toContain(syntheticAttributes()['device.type']);
    }
  });

  test('session.id is unique per call (ULID)', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) seen.add(syntheticAttributes()['session.id']);
    expect(seen.size).toBe(200);
  });

  test('user.tier distribution roughly matches 60/30/10', () => {
    const counts = { bronze: 0, silver: 0, gold: 0 };
    const n = 5000;
    for (let i = 0; i < n; i++) counts[syntheticAttributes()['user.tier']]++;
    expect(counts.bronze / n).toBeGreaterThan(0.55);
    expect(counts.bronze / n).toBeLessThan(0.65);
    expect(counts.silver / n).toBeGreaterThan(0.25);
    expect(counts.silver / n).toBeLessThan(0.35);
    expect(counts.gold / n).toBeGreaterThan(0.05);
    expect(counts.gold / n).toBeLessThan(0.15);
  });
});
```

- [ ] **Step 2: Run tests** — expected: all `synthetic` tests fail (module not found).

- [ ] **Step 3: Implement `src/synthetic.js`**:

```javascript
// src/synthetic.js
import { ulid } from 'ulid';

const REGIONS = ['us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1'];
const DEVICES = ['mobile', 'desktop', 'tablet'];
const TIER_WEIGHTS = [['bronze', 0.6], ['silver', 0.3], ['gold', 0.1]];

function pickRandom(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function pickWeighted(weighted) {
  const r = Math.random();
  let cum = 0;
  for (const [value, weight] of weighted) {
    cum += weight;
    if (r < cum) return value;
  }
  return weighted[weighted.length - 1][0];
}

export function syntheticAttributes() {
  return {
    'user.tier': pickWeighted(TIER_WEIGHTS),
    'geo.region': pickRandom(REGIONS),
    'session.id': ulid(),
    'device.type': pickRandom(DEVICES),
  };
}
```

- [ ] **Step 4: Wire into `src/runner.js`** — extend `withIteration` to accept an `extraAttributes` field, OR have fireOne apply attrs directly. Simpler: apply attrs directly via the span argument that's now passed (from Task 2):

```javascript
import { syntheticAttributes } from './synthetic.js';

// inside fireOne, immediately after iterSpan.addEvent('request.enqueued'):
iterSpan.setAttributes(syntheticAttributes());
```

- [ ] **Step 5: Add integration test** — append to `test/runner.test.js`:

```javascript
describe('runner — synthetic attributes on iteration spans', () => {
  test('iteration span carries user.tier, geo.region, session.id, device.type', async () => {
    const exporter = new InMemorySpanExporter();
    const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    provider.register();

    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    await runner.run(getScenario('happy_path'), { count: 1, concurrency: 1 });

    const iterSpan = exporter.getFinishedSpans().find((s) => s.name === 'scenario.iteration');
    expect(iterSpan.attributes['user.tier']).toMatch(/^(bronze|silver|gold)$/);
    expect(iterSpan.attributes['geo.region']).toMatch(/^(us-east-1|us-west-2|eu-west-1|ap-southeast-1)$/);
    expect(iterSpan.attributes['session.id']).toBeDefined();
    expect(iterSpan.attributes['device.type']).toMatch(/^(mobile|desktop|tablet)$/);

    await hr.close();
    await provider.shutdown();
  });
});
```

NOTE: if Task 2 already registered an `InMemorySpanExporter` provider in a test, only one provider can be globally registered at a time. Make each test instance idempotent (`provider.shutdown()` in afterEach or in the test itself).

- [ ] **Step 6: Run tests** — expected: all 56 tests pass (49 prior + 6 synthetic + 1 integration).

- [ ] **Step 7: Commit**

```bash
git add traffic-gen/src/synthetic.js traffic-gen/test/synthetic.test.js traffic-gen/src/runner.js traffic-gen/test/runner.test.js
git commit -m "feat(otel): synthetic attributes on iteration spans (user.tier, geo.region, session.id, device.type)"
```

---

## Task 4: spanmetrics connector in collector

**Files:**
- Modify: `otel-collector-config.yaml`

- [ ] **Step 1: Read current `otel-collector-config.yaml`** — the user has previously added `otlphttp/helix_sidecar` exporter; preserve all of that.

```bash
cat otel-collector-config.yaml
```

- [ ] **Step 2: Edit the config** to add the `connectors:` block and update the pipelines. The final file should look roughly like:

```yaml
receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

processors:
  batch:

connectors:
  spanmetrics:
    histogram:
      explicit:
        buckets: [10ms, 50ms, 100ms, 500ms, 1s, 5s]
    dimensions:
      - name: http.method
      - name: http.status_code
    metrics_flush_interval: 15s

exporters:
  otlp/jaeger:
    endpoint: jaeger:4317
    tls:
      insecure: true
  debug:
    verbosity: basic
  otlphttp/helix_sidecar:
    endpoint: http://helix-gateway:4318
    tls:
      insecure: true
    sending_queue:
      enabled: true
      num_consumers: 100
      queue_size: 10000

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlp/jaeger, debug, otlphttp/helix_sidecar, spanmetrics]

    metrics:
      receivers: [otlp, spanmetrics]
      processors: [batch]
      exporters: [otlp/jaeger, debug, otlphttp/helix_sidecar]

    logs:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlp/jaeger, debug, otlphttp/helix_sidecar]
```

Preserve any other user-added pieces. Use `Read` then `Edit` to be surgical — do not Write the whole file from scratch.

- [ ] **Step 3: Restart the collector and verify config parses**

```bash
docker compose restart otel-collector
sleep 3
docker logs jaeger-hotrod-otel-collector-1 --tail 40
```

Expected: no config errors. Should see `Everything is ready` message. If `spanmetrics` connector is unknown, the contrib image already has it — verify the image is `otel/opentelemetry-collector-contrib`, not the upstream `otel/opentelemetry-collector` (which lacks contrib connectors).

- [ ] **Step 4: Drive traffic and verify metrics appear in collector debug log**

```bash
curl -sS -X POST -H 'content-type: application/json' -d '{"count":15,"concurrency":5}' http://localhost:8086/api/scenarios/happy_path/run > /dev/null
sleep 20  # spanmetrics flushes every 15s
docker logs jaeger-hotrod-otel-collector-1 --tail 80 | grep -i 'Metrics\|spanmetrics' | tail -20
```

Expected: collector log shows metrics being emitted with names like `traces.spanmetrics.calls.total` and `traces.spanmetrics.duration` (or similar — exact names depend on connector version).

- [ ] **Step 5: Commit**

```bash
git add otel-collector-config.yaml
git commit -m "feat(otel-collector): spanmetrics connector for RED metrics from traces"
```

---

## Task 5: OTel logs SDK + log emission

**Files:**
- Modify: `traffic-gen/package.json` (add log-related deps)
- Modify: `traffic-gen/src/otel.js` (init LoggerProvider in startOtel)
- Create: `traffic-gen/src/log.js`
- Modify: `traffic-gen/src/runner.js` (emit logs at lifecycle moments)
- Modify: `traffic-gen/Dockerfile` (no change expected — `npm install` picks up new deps)

- [ ] **Step 1: Add deps to `package.json`** in the `dependencies` block:

```json
"@opentelemetry/api-logs": "^0.55.0",
"@opentelemetry/sdk-logs": "^0.55.0",
"@opentelemetry/exporter-logs-otlp-http": "^0.55.0",
```

Then install:

```bash
cd /Users/jammicha/dev/jaeger-hotrod/traffic-gen && npm install
```

- [ ] **Step 2: Extend `src/otel.js` `startOtel()`** to also init LoggerProvider. Add these imports at the top:

```javascript
import { LoggerProvider, BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { logs } from '@opentelemetry/api-logs';
```

Inside `startOtel()`, after `sdk.start()`, add:

```javascript
  const loggerProvider = new LoggerProvider({
    resource: resourceFromAttributesOrResource({
      [ATTR_SERVICE_NAME]: SERVICE_NAME,
      [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
      'deployment.environment': 'local',
    }),
  });
  loggerProvider.addLogRecordProcessor(new BatchLogRecordProcessor(new OTLPLogExporter({
    url: `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318'}/v1/logs`,
  })));
  logs.setGlobalLoggerProvider(loggerProvider);
```

NOTE: The Resource construction pattern in this codebase is `new Resource({...})` per the Task 6 deviation. The existing trace SDK uses that pattern. Match it for the LoggerProvider too — likely:

```javascript
new LoggerProvider({ resource: new Resource({...}) })
```

The implementer should check `otel.js` to see exactly how Resource was constructed for the trace SDK and mirror it.

- [ ] **Step 3: Create `src/log.js`**:

```javascript
// src/log.js
import { logs, SeverityNumber } from '@opentelemetry/api-logs';

const logger = logs.getLogger('traffic-generator');

function emit(severity, body, attributes = {}) {
  logger.emit({
    severityNumber: severity,
    body,
    attributes,
    // trace_id/span_id auto-attached by SDK from active context
  });
}

export const log = {
  info: (body, attrs) => emit(SeverityNumber.INFO, body, attrs),
  warn: (body, attrs) => emit(SeverityNumber.WARN, body, attrs),
  error: (body, attrs) => emit(SeverityNumber.ERROR, body, attrs),
};
```

- [ ] **Step 4: Wire logs into `src/runner.js`**:

Add import:
```javascript
import { log } from './log.js';
```

Then add `log.info/warn` calls at these points:

- In `runBurst` and `startSustainedLike`, right after `tracker.markStart(...)`:
  ```javascript
  log.info(`scenario.${scenario.id} started`, {
    'scenario.id': scenario.id, 'scenario.run_id': runId, 'scenario.mode': /* 'burst' or modeLabel */,
  });
  ```

- In `fireOne` after `iterSpan.addEvent('request.dispatched', ...)`:
  ```javascript
  log.info(`request dispatched (customer=${customerId})`, {
    'scenario.target_customer_id': customerId,
  });
  ```

- After `iterSpan.addEvent('response.received', ...)`:
  ```javascript
  const severity = res.ok ? 'info' : 'warn';
  log[severity](`response ${res.status}`, { 'http.status_code': res.status });
  ```

- When `tracker.setError(scenarioId, 'hotrod_unreachable')` is called, before `ctrl.abort()`:
  ```javascript
  log.warn(`hotrod_unreachable: stopping ${scenarioId}`, {
    'scenario.id': scenarioId, 'consecutive_failures': next,
  });
  ```

- In the abort cleanup listener of `startSustainedLike`, before `endScenarioRoot`:
  ```javascript
  log.info(`scenario.${scenario.id} stopped`, {
    'scenario.id': scenario.id, 'scenario.run_id': currentRunId,
  });
  ```

- After burst completion in `runBurst`, before `endScenarioRoot`:
  ```javascript
  log.info(`scenario.${scenario.id} completed`, {
    'scenario.id': scenario.id, 'scenario.run_id': runId, 'sent': count,
  });
  ```

- [ ] **Step 5: Rebuild container** and verify logs reach the collector

```bash
cd /Users/jammicha/dev/jaeger-hotrod && docker compose up -d --build traffic-gen
sleep 4
curl -sS -X POST -H 'content-type: application/json' -d '{}' http://localhost:8086/api/scenarios/happy_path/run > /dev/null
sleep 5
docker logs jaeger-hotrod-otel-collector-1 --tail 40 | grep -i 'Logs\|log' | tail -20
```

Expected: collector log shows incoming Logs batch from traffic-generator service.

- [ ] **Step 6: Run unit tests** — `cd traffic-gen && npm test`. Expected: still 56 passing (logs don't have unit tests; verified end-to-end).

- [ ] **Step 7: Commit**

```bash
git add traffic-gen/package.json traffic-gen/package-lock.json traffic-gen/src/otel.js traffic-gen/src/log.js traffic-gen/src/runner.js
git commit -m "feat(otel): logs SDK with trace-correlated log emission"
```

---

## Final verification

After Task 5:

- [ ] **Smoke test all 5 enhancements end-to-end**

```bash
cd /Users/jammicha/dev/jaeger-hotrod
docker compose up -d
sleep 5
# Fire one of each kind
curl -sS -X POST -H 'content-type: application/json' -d '{}' http://localhost:8086/api/scenarios/happy_path/run | head -1
curl -sS -X POST -H 'content-type: application/json' -d '{}' http://localhost:8086/api/scenarios/black_friday/run | head -1
curl -sS -X POST http://localhost:8086/api/scenarios/error_storm/run | head -1
sleep 2
curl -sS -X POST http://localhost:8086/api/scenarios/error_storm/stop | head -1
sleep 20  # spanmetrics flush
echo "--- traffic-generator service in Jaeger ---"
curl -sS "http://localhost:16686/api/services" | grep -i traffic-generator
echo "--- collector recent activity ---"
docker logs jaeger-hotrod-otel-collector-1 --tail 60 | grep -i 'Traces\|Metrics\|Logs' | tail -20
```

Expected:
- `traffic-generator` in service list (still)
- Collector log shows Traces, Metrics (from spanmetrics), AND Logs batches all flowing

- [ ] **Update test count in README** (if relevant). Current README mentions tests — append note about enhancement coverage if appropriate (skip if not).

---

## Out of scope (deliberately, per spec §8)

- Generator-side metrics SDK (RED metrics now come from spanmetrics)
- Span links between iterations
- Exemplars on metrics
- Tail sampling
- Custom resource detection

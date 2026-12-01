// test/runner.test.js
import { test, expect, describe, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { createRunner } from '../src/runner.js';
import { createTracker } from '../src/tracker.js';
import { getScenario } from '../src/scenarios.js';
import { startMockHotrod } from './helpers/mock-hotrod.js';
import { NodeTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-node';
import { trace } from '@opentelemetry/api';

// Shared OTel exporter/provider used by the span-inspection describe blocks below.
let exporter, provider;

beforeAll(() => {
  exporter = new InMemorySpanExporter();
  provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  // Use setDelegate so we can install our provider even after other tests have
  // already triggered the global ProxyTracerProvider to set its delegate.
  trace.getTracerProvider().setDelegate(provider);
});

afterAll(async () => {
  await provider.shutdown();
});

describe('runner — burst mode', () => {
  let hr, tracker, runner;

  beforeEach(async () => {
    hr = await startMockHotrod();
    tracker = createTracker({ maxInFlight: 100 });
    runner = createRunner({ tracker, hotrodUrl: hr.url });
  });

  afterEach(async () => { await hr.close(); });

  test('route_saturation fires the configured count of requests', async () => {
    const result = await runner.run(getScenario('route_saturation'), { count: 7, concurrency: 7 });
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
    await runner.run(getScenario('route_saturation'), { count: 10, concurrency: 3 });
    clearInterval(peek);
    // at no point should more than 3 be in flight at once
    expect(Math.max(...observed)).toBeLessThanOrEqual(3);
  });

  test('refuses to start when burst would exceed cap', async () => {
    const tracker = createTracker({ maxInFlight: 5 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    // pre-reserve 4 to leave only 1 slot
    tracker.reserve(4);
    const result = await runner.run(getScenario('route_saturation'), { count: 3, concurrency: 3 });
    expect(result.status).toBe('cap_exceeded');
    expect(hr.requests).toHaveLength(0);
    tracker.release(4);
  });

  test('releases in-flight slots after completion', async () => {
    await runner.run(getScenario('route_saturation'), { count: 5, concurrency: 5 });
    expect(tracker.inFlight()).toBe(0);
  });

  test('records to history and updates scenario state', async () => {
    const result = await runner.run(getScenario('route_saturation'), { count: 3, concurrency: 3 });
    const hist = tracker.history();
    expect(hist).toHaveLength(1);
    expect(hist[0].scenarioId).toBe('route_saturation');
    expect(hist[0].runId).toBe(result.runId);
    expect(hist[0].endedAt).toBeTruthy();
  });

  test('black_friday burst pins all calls to the same customer id', async () => {
    await runner.run(getScenario('black_friday'), { count: 5, concurrency: 5 });
    const seen = new Set(hr.requests.map((r) => r.query.customer));
    expect(seen.size).toBe(1);
  });
});

describe('runner — sustained mode', () => {
  let hr, tracker, runner;

  beforeEach(async () => {
    hr = await startMockHotrod();
    tracker = createTracker({ maxInFlight: 100 });
    runner = createRunner({ tracker, hotrodUrl: hr.url });
  });

  afterEach(async () => { await hr.close(); });

  test('fires at approximately the configured rps (with fluctuate=false)', async () => {
    // Use a fresh runner with fluctuation off so rps is the constant rate.
    // (Production runners default fluctuate=true, where the rps knob is a
    // ceiling — see the dedicated test below.)
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, fluctuate: false });
    const result = await runner.run(getScenario('error_storm'), { rps: 20, duration: 0.5 });
    expect(result.status).toBe('started');
    await new Promise((r) => setTimeout(r, 600));
    // expect ~10 requests (20 rps × 0.5s), allow generous slack for timer jitter
    expect(hr.requests.length).toBeGreaterThanOrEqual(6);
    expect(hr.requests.length).toBeLessThanOrEqual(14);
  });

  test('sustained rps fluctuates below the knob ceiling when fluctuate=true (default)', async () => {
    // With fluctuation on, the wave starts at ~15% of max and ramps over 30s.
    // Over a short 1.5s window we should fire FEWER requests than the
    // constant-rate baseline (10 over 0.5s -> would be 30 in 1.5s).
    // Confirm the rate is meaningfully below the ceiling.
    runner.run(getScenario('error_storm'), { rps: 20, duration: 1.5 });
    await new Promise((r) => setTimeout(r, 1700));
    // Constant-rate would be ~30 in 1.5s. Fluctuating should be well below.
    expect(hr.requests.length).toBeGreaterThan(0);
    expect(hr.requests.length).toBeLessThan(25);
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

  test('respects string-based duration (e.g. "0.5s", "1s") in sustained scenarios', async () => {
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, fluctuate: false });
    // Use "0.5s" string duration
    await runner.run(getScenario('error_storm'), { rps: 50, duration: '0.5s' });
    expect(tracker.isActive('error_storm')).toBe(true);
    await new Promise((r) => setTimeout(r, 650));
    // Should have automatically stopped after 0.5s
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
    expect(() => runner.stop('baseline')).not.toThrow();
  });
});

describe('runner — ramp mode', () => {
  let hr, tracker, runner;
  beforeEach(async () => {
    hr = await startMockHotrod();
    tracker = createTracker({ maxInFlight: 200 });
    runner = createRunner({ tracker, hotrodUrl: hr.url });
  });
  afterEach(async () => { await hr.close(); });

  test('fires more requests in the second half of the ramp than the first', async () => {
    // Use fluctuate=false so the linear ramp shape is preserved without
    // noise (otherwise the half-vs-half comparison can flake).
    const tracker = createTracker({ maxInFlight: 200 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, fluctuate: false });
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

describe('runner — hotrod unreachable', () => {
  test('sustained self-stops after 3 consecutive failures', async () => {
    const hr = await startMockHotrod();
    hr.setForceFail(true);
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, unreachableThreshold: 3, fluctuate: false });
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

  test('does not double-count errors on network failure', async () => {
    const hr = await startMockHotrod();
    hr.setForceFail(true);
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, unreachableThreshold: 1000 });
    // fire a small burst that will all fail
    await runner.run(getScenario('route_saturation'), { count: 3, concurrency: 3 });
    const st = tracker.scenarioState('route_saturation');
    // 3 sent, 3 errors (not 6 — double-count would yield 6)
    expect(st.sent).toBe(3);
    expect(st.errors).toBe(3);
    await hr.close();
  });

  test('sets lastError = hotrod_unreachable when threshold trips', async () => {
    const hr = await startMockHotrod();
    hr.setForceFail(true);
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, unreachableThreshold: 3, fluctuate: false });
    runner.run(getScenario('error_storm'), { rps: 30, duration: 'forever' });
    await new Promise((r) => setTimeout(r, 500));
    expect(tracker.isActive('error_storm')).toBe(false);
    expect(tracker.scenarioState('error_storm').lastError).toBe('hotrod_unreachable');
    await hr.close();
  });

  test('lastError clears on a subsequent success', async () => {
    const hr = await startMockHotrod();
    hr.setForceFail(true);
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, unreachableThreshold: 100 });
    runner.run(getScenario('error_storm'), { rps: 30, duration: 'forever' });
    await new Promise((r) => setTimeout(r, 100));
    // hotrod comes back
    hr.setForceFail(false);
    await new Promise((r) => setTimeout(r, 200));
    // a success should have cleared lastError
    expect(tracker.scenarioState('error_storm').lastError).toBeFalsy();
    runner.stop('error_storm');
    await hr.close();
  });
});

describe('runner — baggage propagation', () => {
  test('outbound fetch carries baggage with scenario.id, scenario.run_id, scenario.mode', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    const result = await runner.run(getScenario('route_saturation'), { count: 1, concurrency: 1 });
    expect(hr.requests).toHaveLength(1);
    const baggageHeader = hr.requests[0].headers.baggage;
    expect(baggageHeader).toBeDefined();
    expect(baggageHeader).toContain('scenario.id=route_saturation');
    expect(baggageHeader).toContain(`scenario.run_id=${result.runId}`);
    expect(baggageHeader).toContain('scenario.mode=burst');
    await hr.close();
  });

  test('sustained scenarios propagate mode=sustained in baggage', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, fluctuate: false });
    runner.run(getScenario('error_storm'), { rps: 20, duration: 0.3 });
    await new Promise((r) => setTimeout(r, 400));
    expect(hr.requests.length).toBeGreaterThan(0);
    expect(hr.requests[0].headers.baggage).toContain('scenario.mode=sustained');
    await hr.close();
  });

  test('a per-run clean override adds tg.clean=1 regardless of the scenario default', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    await runner.run(getScenario('route_saturation'), { count: 1, concurrency: 1, clean: true });
    expect(hr.requests).toHaveLength(1);
    expect(hr.requests[0].headers.baggage).toContain('tg.clean=1');
    await hr.close();
  });

  test('clean:false suppresses tg.clean for a scenario that defaults to clean', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url, fluctuate: false });
    runner.run(getScenario('baseline'), { rps: 20, duration: 0.3, clean: false });
    await new Promise((r) => setTimeout(r, 400));
    expect(hr.requests.length).toBeGreaterThan(0);
    expect(hr.requests[0].headers.baggage).not.toContain('tg.clean');
    await hr.close();
  });

  test('per-iteration baggage from nextCall propagates to the outbound header', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    const scenario = {
      ...getScenario('route_saturation'),
      nextCall: () => ({ customerId: 123, baggage: { 'chaos.db_timeout': '1', 'chaos.pool_exhausted': '1' } }),
    };
    await runner.run(scenario, { count: 1, concurrency: 1 });

    expect(hr.requests).toHaveLength(1);
    const baggage = hr.requests[0].headers.baggage;
    expect(baggage).toContain('chaos.db_timeout=1');
    expect(baggage).toContain('chaos.pool_exhausted=1');
    // Default per-run flags still present.
    expect(baggage).toContain('scenario.id=route_saturation');
    await hr.close();
  });

  test('the effective clean flag is recorded on the run state', async () => {
    const hr = await startMockHotrod();
    const tracker = createTracker({ maxInFlight: 100 });
    const runner = createRunner({ tracker, hotrodUrl: hr.url });
    await runner.run(getScenario('route_saturation'), { count: 1, concurrency: 1, clean: true });
    expect(tracker.scenarioState('route_saturation').clean).toBe(true);
    await hr.close();
  });
});

describe('runner — per-iteration traces', () => {
  beforeEach(() => {
    exporter.reset();
  });

  test('each iteration is its own root trace (unique trace_id, no parent span)', async () => {
    const hr = await startMockHotrod();
    try {
      const tracker = createTracker({ maxInFlight: 100 });
      const runner = createRunner({ tracker, hotrodUrl: hr.url });
      await runner.run(getScenario('route_saturation'), { count: 5, concurrency: 5 });

      const iterSpans = exporter.getFinishedSpans().filter((s) => s.name === 'scenario.route_saturation');
      expect(iterSpans.length).toBe(5);

      // Each iteration span should have no parent (it's a root)
      for (const s of iterSpans) {
        expect(s.parentSpanContext?.spanId).toBeUndefined();
      }

      // Each iteration should have a unique trace_id (5 distinct traces)
      const traceIds = new Set(iterSpans.map((s) => s.spanContext().traceId));
      expect(traceIds.size).toBe(5);
    } finally {
      await hr.close();
    }
  });

  test('iteration root carries scenario.id, scenario.run_id, scenario.mode as attributes', async () => {
    const hr = await startMockHotrod();
    try {
      const tracker = createTracker({ maxInFlight: 100 });
      const runner = createRunner({ tracker, hotrodUrl: hr.url });
      const result = await runner.run(getScenario('route_saturation'), { count: 1, concurrency: 1 });

      const iterSpan = exporter.getFinishedSpans().find((s) => s.name === 'scenario.route_saturation');
      expect(iterSpan.attributes['scenario.id']).toBe('route_saturation');
      expect(iterSpan.attributes['scenario.run_id']).toBe(result.runId);
      expect(iterSpan.attributes['scenario.mode']).toBe('burst');
    } finally {
      await hr.close();
    }
  });
});

describe('runner — iteration span events', () => {
  beforeEach(() => {
    exporter.reset();
  });

  test('iteration span has request.enqueued, request.dispatched, and response.received events', async () => {
    const hr = await startMockHotrod();
    try {
      const tracker = createTracker({ maxInFlight: 100 });
      const runner = createRunner({ tracker, hotrodUrl: hr.url });
      await runner.run(getScenario('route_saturation'), { count: 1, concurrency: 1 });

      const spans = exporter.getFinishedSpans();
      const iterSpan = spans.find((s) => s.name === 'scenario.route_saturation');
      expect(iterSpan).toBeDefined();
      const eventNames = iterSpan.events.map((e) => e.name);
      expect(eventNames).toContain('request.enqueued');
      expect(eventNames).toContain('request.dispatched');
      expect(eventNames).toContain('response.received');

      const respEvent = iterSpan.events.find((e) => e.name === 'response.received');
      expect(respEvent.attributes['http.status_code']).toBe(200);
    } finally {
      await hr.close();
    }
  });

  test('response.received event has http.status_code=500 for error_storm', async () => {
    const hr = await startMockHotrod();
    try {
      const tracker = createTracker({ maxInFlight: 100 });
      const runner = createRunner({ tracker, hotrodUrl: hr.url, fluctuate: false });
      runner.run(getScenario('error_storm'), { rps: 30, duration: 0.2 });
      await new Promise((r) => setTimeout(r, 300));

      const iterSpans = exporter.getFinishedSpans().filter((s) => s.name === 'scenario.error_storm');
      expect(iterSpans.length).toBeGreaterThan(0);
      const respEvent = iterSpans[0].events.find((e) => e.name === 'response.received');
      expect(respEvent.attributes['http.status_code']).toBe(500);
    } finally {
      await hr.close();
    }
  });
});

describe('runner — synthetic attributes on iteration spans', () => {
  beforeEach(() => {
    exporter.reset();
  });

  test('iteration span carries user.tier, geo.region, session.id, device.type', async () => {
    const hr = await startMockHotrod();
    try {
      const tracker = createTracker({ maxInFlight: 100 });
      const runner = createRunner({ tracker, hotrodUrl: hr.url });
      await runner.run(getScenario('route_saturation'), { count: 1, concurrency: 1 });

      const iterSpan = exporter.getFinishedSpans().find((s) => s.name === 'scenario.route_saturation');
      expect(iterSpan.attributes['user.tier']).toMatch(/^(bronze|silver|gold)$/);
      expect(iterSpan.attributes['geo.region']).toMatch(/^(us-east-1|us-west-2|eu-west-1|ap-southeast-1)$/);
      expect(iterSpan.attributes['session.id']).toBeDefined();
      expect(iterSpan.attributes['device.type']).toMatch(/^(mobile|desktop|tablet)$/);
    } finally {
      await hr.close();
    }
  });
});

describe('runner — chaos error injection', () => {
  test('increments scenario error count and does not hit the hotrod backend', async () => {
    const hr = await startMockHotrod();
    try {
      const tracker = createTracker({ maxInFlight: 100 });
      const runner = createRunner({ tracker, hotrodUrl: hr.url });
      await runner.run(getScenario('route_saturation'), { count: 3, concurrency: 3, errorRate: 100 });
      
      const st = tracker.scenarioState('route_saturation');
      expect(st.sent).toBe(3);
      expect(st.errors).toBe(3);
      expect(hr.requests).toHaveLength(0); // requests were not sent to hotrod because of early chaos error
    } finally {
      await hr.close();
    }
  });
});


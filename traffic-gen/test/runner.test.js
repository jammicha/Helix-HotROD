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

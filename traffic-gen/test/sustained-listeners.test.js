// test/sustained-listeners.test.js
import { test, expect } from 'vitest';
import { listenerCount } from 'node:events';
import { createRunner } from '../src/runner.js';
import { createTracker } from '../src/tracker.js';
import { getScenario } from '../src/scenarios.js';
import { startMockHotrod } from './helpers/mock-hotrod.js';

// A sustained scenario schedules one timer per tick. If every tick also adds an
// 'abort' listener to the scenario's AbortSignal, the listener count grows with
// the run length and Node emits MaxListenersExceededWarning. Track the signals
// the runner creates and assert the count stays constant instead.
test('sustained scheduling keeps abort listeners bounded', async () => {
  const hr = await startMockHotrod();
  const tracker = createTracker({ maxInFlight: 1000 });
  const runner = createRunner({ tracker, hotrodUrl: hr.url });

  const OriginalAbortController = globalThis.AbortController;
  const signals = [];
  globalThis.AbortController = class extends OriginalAbortController {
    constructor() {
      super();
      signals.push(this.signal);
    }
  };

  try {
    await runner.run(getScenario('baseline'), {
      rps: 50,
      duration: '1s',
      fluctuate: false,
      clean: true,
    });

    // Let ~20 ticks accumulate while the scenario is still running.
    await new Promise((r) => setTimeout(r, 400));

    const worst = Math.max(0, ...signals.map((s) => listenerCount(s, 'abort')));
    expect(worst).toBeLessThanOrEqual(4);
  } finally {
    runner.stopAll();
    globalThis.AbortController = OriginalAbortController;
    await hr.close();
  }
});

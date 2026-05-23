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

    if (!tracker.canReserve(count)) {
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
      tasks.push(limit(() => {
        tracker.reserve(1);
        return fireOne({ rootSpan, iteration: i, customerId, scenarioId: scenario.id })
          .catch(() => { tracker.incrementErrors(scenario.id); })
          .finally(() => tracker.release(1));
      }));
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

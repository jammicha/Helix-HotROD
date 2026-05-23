// src/runner.js
import pLimit from 'p-limit';
import {
  mintRunId,
  startScenarioRoot,
  withIteration,
  endScenarioRoot,
} from './otel.js';
import { syntheticAttributes } from './synthetic.js';
import { log } from './log.js';

export function createRunner({ tracker, hotrodUrl, unreachableThreshold = 3, rolloverMs = 5 * 60 * 1000 }) {
  if (!tracker) throw new Error('tracker is required');
  if (!hotrodUrl) throw new Error('hotrodUrl is required');

  const activeAborts = new Map(); // scenarioId -> AbortController
  const consecutiveFailures = new Map(); // scenarioId -> count

  async function fireOne({ rootSpan, iteration, customerId, scenarioId, runId, mode }) {
    tracker.incrementSent(scenarioId);
    const baggageEntries = {
      'scenario.id': scenarioId,
      'scenario.run_id': runId,
      'scenario.mode': mode,
    };
    // Build W3C baggage header string explicitly so it is always injected,
    // even when the OTel SDK is not initialised (e.g. in unit tests).
    const baggageHeader = Object.entries(baggageEntries)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join(',');
    return withIteration(rootSpan, { iteration, targetCustomerId: customerId, baggageEntries }, async (iterSpan) => {
      iterSpan.addEvent('request.enqueued');
      iterSpan.setAttributes(syntheticAttributes());
      let success = false;
      try {
        iterSpan.addEvent('request.dispatched', { 'http.url': `/dispatch?customer=${customerId}` });
        log.info(`request dispatched (customer=${customerId})`, {
          'scenario.target_customer_id': customerId,
        });
        const res = await fetch(`${hotrodUrl}/dispatch?customer=${customerId}`, {
          headers: { baggage: baggageHeader },
        });
        try { await res.text(); } catch { /* ignore */ }
        // hotrod returns 500 for invalid customer — that's still a "reachable" response
        success = true;
        iterSpan.addEvent('response.received', { 'http.status_code': res.status });
        const sev = res.ok ? 'info' : 'warn';
        log[sev](`response ${res.status}`, { 'http.status_code': res.status });
        tracker.clearError(scenarioId);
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
            tracker.setError(scenarioId, 'hotrod_unreachable');
            log.warn(`hotrod_unreachable: stopping ${scenarioId}`, {
              'scenario.id': scenarioId,
              'consecutive_failures': next,
            });
            const ctrl = activeAborts.get(scenarioId);
            if (ctrl) ctrl.abort();
          }
        }
      }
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
    log.info(`scenario.${scenario.id} started`, {
      'scenario.id': scenario.id,
      'scenario.run_id': runId,
      'scenario.mode': 'burst',
    });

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
        return fireOne({ rootSpan, iteration: i, customerId, scenarioId: scenario.id, runId, mode: 'burst' })
          .catch(() => { /* fireOne already incremented errors; this just suppresses the rejection */ })
          .finally(() => tracker.release(1));
      }));
    }
    await Promise.all(tasks);

    endScenarioRoot(rootSpan, 'completed');
    log.info(`scenario.${scenario.id} completed`, {
      'scenario.id': scenario.id,
      'scenario.run_id': runId,
      'sent': count,
    });
    tracker.markStop(scenario.id);

    const endedAt = new Date().toISOString();
    tracker.recordRun({ runId, scenarioId: scenario.id, startedAt, endedAt });

    return { status: 'completed', runId };
  }

  function runSustained(scenario, params) {
    const rps = Number(params.rps ?? scenario.defaults.sustained?.rps ?? 1);
    const duration = params.duration ?? scenario.defaults.sustained?.duration ?? 'forever';
    return startSustainedLike(scenario, { rps, duration, modeLabel: 'sustained', getRpsAt: () => rps });
  }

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

  function startSustainedLike(scenario, { rps, duration, modeLabel, getRpsAt }) {
    if (activeAborts.has(scenario.id)) {
      return { status: 'already_running', runId: tracker.scenarioState(scenario.id)?.runId };
    }
    const initialRunId = mintRunId();
    const startedAt = new Date().toISOString();
    const ctrl = new AbortController();
    activeAborts.set(scenario.id, ctrl);
    tracker.markStart(scenario.id, { runId: initialRunId, mode: modeLabel });
    log.info(`scenario.${scenario.id} started`, {
      'scenario.id': scenario.id,
      'scenario.run_id': initialRunId,
      'scenario.mode': modeLabel,
    });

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
      fireOne({ rootSpan: currentRoot, iteration, customerId, scenarioId: scenario.id, runId: currentRunId, mode: modeLabel })
        .catch(() => { /* fireOne already incremented errors; this just suppresses the rejection */ })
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
      log.info(`scenario.${scenario.id} stopped`, {
        'scenario.id': scenario.id,
        'scenario.run_id': currentRunId,
      });
      endScenarioRoot(currentRoot, 'stopped');
      const endedAt = new Date().toISOString();
      tracker.recordRun({ runId: currentRunId, scenarioId: scenario.id, startedAt: currentStartedAt, endedAt });
    }, { once: true });

    scheduleNext();
    scheduleRollover();
    return { status: 'started', runId: initialRunId };
  }

  return {
    async run(scenario, params = {}) {
      if (scenario.mode === 'burst') return runBurst(scenario, params);
      if (scenario.mode === 'sustained') return runSustained(scenario, params);
      if (scenario.mode === 'ramp') return runRamp(scenario, params);
      throw new Error(`unknown mode: ${scenario.mode}`);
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

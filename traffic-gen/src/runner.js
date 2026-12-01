// src/runner.js
import pLimit from 'p-limit';
import { mintRunId, withIteration } from './otel.js';
import { syntheticAttributes } from './synthetic.js';
import { log } from './log.js';

function parseDuration(val) {
  if (val === undefined || val === null) return 'forever';
  if (typeof val === 'number') return val;
  const s = String(val).trim().toLowerCase();
  if (s === '' || s === 'forever' || s === 'infinity' || s === '∞' || s === 'inf') return 'forever';
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)?$/);
  if (!m) return 'forever';
  const n = Number(m[1]);
  if (!isFinite(n) || n <= 0) return 'forever';
  const u = m[2] || 's';
  if (u.startsWith('h')) return n * 3600;
  if (u.startsWith('m')) return n * 60;
  return n;
}

export function createRunner({ tracker, hotrodUrl, unreachableThreshold = 3, fluctuate = true }) {
  if (!tracker) throw new Error('tracker is required');
  if (!hotrodUrl) throw new Error('hotrodUrl is required');

  const activeAborts = new Map(); // scenarioId -> AbortController
  const consecutiveFailures = new Map(); // scenarioId -> count

  async function fireOne({ iteration, customerId, scenarioId, runId, mode, clean, fastCustomer, cascade, delay, errorRate, extraBaggage }) {
    tracker.incrementSent(scenarioId);
    const baggageEntries = {
      'scenario.id': scenarioId,
      'scenario.run_id': runId,
      'scenario.mode': mode,
    };
    // Per-iteration fault flags returned by scenario.nextCall(). These let a
    // scenario mix several failure modes within a single run.
    if (extraBaggage) Object.assign(baggageEntries, extraBaggage);
    // `tg.clean=1` tells the patched hotrod to skip its synthetic delays
    // and the 1-in-5 Redis flake. Only `baseline` sets clean=true.
    if (clean) baggageEntries['tg.clean'] = '1';
    // route-saturation keeps customer lookups fast so the route pool saturates;
    // flash-sale-meltdown fails the customer DB so the error cascades upstream.
    if (fastCustomer) baggageEntries['tg.fast_customer'] = '1';
    if (cascade) baggageEntries['tg.cascade'] = '1';
    if (delay) baggageEntries['chaos.delay'] = String(delay);
    if (errorRate) baggageEntries['chaos.error_rate'] = String(errorRate);
    // Each iteration becomes its own root trace, carrying scenario context
    // as attributes so AIOps / Jaeger can filter / group by scenario.id.
    const scenarioAttributes = {
      'scenario.id': scenarioId,
      'scenario.run_id': runId,
      'scenario.mode': mode,
    };
    // Build W3C baggage header string explicitly so it is always injected,
    // even when the OTel SDK is not initialised (e.g. in unit tests).
    const baggageHeader = Object.entries(baggageEntries)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join(',');
    try {
      return await withIteration({ iteration, targetCustomerId: customerId, baggageEntries, scenarioAttributes, scenarioId, delay, errorRate }, async (iterSpan) => {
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
    } catch (err) {
      if (err.message.includes('Synthetic Chaos Error')) {
        tracker.incrementErrors(scenarioId);
        log.warn(err.message, { 'scenario.id': scenarioId });
      }
      throw err;
    }
  }

  // A per-run override (the UI's global "Clean mode") wins over the
  // scenario's baked-in flag, so operators can A/B clean vs. faulty traffic.
  function resolveClean(scenario, params) {
    return params.clean !== undefined ? Boolean(params.clean) : Boolean(scenario.clean);
  }

  async function runBurst(scenario, params) {
    const count = Number(params.count ?? scenario.defaults.burst?.count ?? 10);
    const concurrency = Number(params.concurrency ?? scenario.defaults.burst?.concurrency ?? 5);
    const delay = Number(params.delay ?? scenario.defaults.burst?.delay ?? 0);
    const errorRate = Number(params.errorRate ?? scenario.defaults.burst?.errorRate ?? 0);
    const clean = resolveClean(scenario, params);

    if (!tracker.canReserve(count)) {
      return { status: 'cap_exceeded', runId: null, reason: `would exceed in-flight cap (currently ${tracker.inFlight()}/${tracker.maxInFlight()})` };
    }

    const runId = mintRunId();
    const startedAt = new Date().toISOString();
    tracker.markStart(scenario.id, { runId, mode: 'burst', clean });
    log.info(`scenario.${scenario.id} started`, {
      'scenario.id': scenario.id,
      'scenario.run_id': runId,
      'scenario.mode': 'burst',
    });

    const limit = pLimit(concurrency);
    const tasks = [];
    for (let i = 0; i < count; i++) {
      const { customerId, baggage } = scenario.nextCall(i, { runSeed: runId });
      tasks.push(limit(() => {
        tracker.reserve(1);
        return fireOne({ iteration: i, customerId, scenarioId: scenario.id, runId, mode: 'burst', clean, fastCustomer: scenario.fastCustomer, cascade: scenario.cascade, delay, errorRate, extraBaggage: baggage })
          .catch(() => { /* fireOne already incremented errors; this just suppresses the rejection */ })
          .finally(() => tracker.release(1));
      }));
    }
    await Promise.all(tasks);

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
    const maxRps = Number(params.rps ?? scenario.defaults.sustained?.rps ?? 1);
    const duration = parseDuration(params.duration ?? scenario.defaults.sustained?.duration ?? 'forever');
    const delay = Number(params.delay ?? scenario.defaults.sustained?.delay ?? 0);
    const errorRate = Number(params.errorRate ?? scenario.defaults.sustained?.errorRate ?? 0);
    const shouldFluctuate = params.fluctuate !== undefined ? !!params.fluctuate : fluctuate;
    // The knob is interpreted as MAX rps. With fluctuation on (default),
    // actual rps follows a 30-second cosine wave that swings ~15% → 100% of
    // max, plus ±5% noise. With fluctuation off (tests), rps is constant.
    const periodMs = 30 * 1000;
    const getRpsAt = shouldFluctuate
      ? (elapsedMs) => {
          const phase = (elapsedMs % periodMs) / periodMs;
          // Starts at 0 (trough), peaks at half-period, back to 0 at full period
          const wave = 0.5 - 0.5 * Math.cos(2 * Math.PI * phase);
          const noise = (Math.random() - 0.5) * 0.1;
          const factor = Math.max(0.05, Math.min(1.0, 0.15 + 0.85 * wave + noise));
          return maxRps * factor;
        }
      : () => maxRps;
    return startSustainedLike(scenario, { rps: maxRps, duration, modeLabel: 'sustained', getRpsAt, delay, errorRate, clean: resolveClean(scenario, params) });
  }

  function runRamp(scenario, params) {
    const baseRps = Number(params.baseRps ?? scenario.defaults.ramp?.baseRps ?? 1);
    const maxRps = Number(params.maxRps ?? scenario.defaults.ramp?.maxRps ?? 50);
    const rampDuration = Number(params.rampDuration ?? scenario.defaults.ramp?.rampDuration ?? 60); // seconds
    const delay = Number(params.delay ?? scenario.defaults.ramp?.delay ?? 0);
    const errorRate = Number(params.errorRate ?? scenario.defaults.ramp?.errorRate ?? 0);
    const shouldFluctuate = params.fluctuate !== undefined ? !!params.fluctuate : fluctuate;
    const rampMs = rampDuration * 1000;
    const getRpsAt = (elapsedMs) => {
      const t = Math.min(1, elapsedMs / rampMs);
      const target = baseRps + t * (maxRps - baseRps);
      // Add ±10% jitter so the ramp doesn't look perfectly linear
      const noise = shouldFluctuate ? (Math.random() - 0.5) * 0.2 * target : 0;
      return Math.max(0.1, target + noise);
    };
    return startSustainedLike(scenario, { rps: maxRps, duration: 'forever', modeLabel: 'ramp', getRpsAt, delay, errorRate, clean: resolveClean(scenario, params) });
  }

  function startSustainedLike(scenario, { rps, duration, modeLabel, getRpsAt, delay, errorRate, clean }) {
    if (activeAborts.has(scenario.id)) {
      return { status: 'already_running', runId: tracker.scenarioState(scenario.id)?.runId };
    }
    const runId = mintRunId();
    const startedAt = new Date().toISOString();
    const ctrl = new AbortController();
    activeAborts.set(scenario.id, ctrl);
    tracker.markStart(scenario.id, { runId, mode: modeLabel, clean });
    log.info(`scenario.${scenario.id} started`, {
      'scenario.id': scenario.id,
      'scenario.run_id': runId,
      'scenario.mode': modeLabel,
    });

    let iteration = 0;
    const tickStart = Date.now();

    const tick = () => {
      if (ctrl.signal.aborted) return;
      const currentRps = getRpsAt(Date.now() - tickStart);
      if (currentRps <= 0) return scheduleNext();
      if (!tracker.canReserve(1)) {
        // Cap reached — record as a log event (no scenario root span exists anymore)
        log.warn(`request.refused_safety_cap (scenario=${scenario.id})`, {
          'scenario.id': scenario.id,
          'scenario.run_id': runId,
        });
        return scheduleNext();
      }
      tracker.reserve(1);
      const { customerId, baggage } = scenario.nextCall(iteration++, { runSeed: runId });
      fireOne({ iteration, customerId, scenarioId: scenario.id, runId, mode: modeLabel, clean, fastCustomer: scenario.fastCustomer, cascade: scenario.cascade, delay, errorRate, extraBaggage: baggage })
        .catch(() => { /* fireOne already incremented errors; this just suppresses the rejection */ })
        .finally(() => tracker.release(1));
      scheduleNext();
    };

    // Only one tick is ever pending. Keep a single reference and clear it from
    // one abort listener below; adding a listener per tick leaked one listener
    // on ctrl.signal every interval until MaxListenersExceededWarning fired.
    let pendingTimer = null;

    function scheduleNext() {
      if (ctrl.signal.aborted) return;
      const currentRps = getRpsAt(Date.now() - tickStart);
      const intervalMs = currentRps > 0 ? 1000 / currentRps : 1000;
      pendingTimer = setTimeout(tick, intervalMs);
    }

    ctrl.signal.addEventListener('abort', () => {
      if (pendingTimer) clearTimeout(pendingTimer);
    }, { once: true });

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
        'scenario.run_id': runId,
      });
      const endedAt = new Date().toISOString();
      tracker.recordRun({ runId, scenarioId: scenario.id, startedAt, endedAt });
    }, { once: true });

    scheduleNext();
    return { status: 'started', runId };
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

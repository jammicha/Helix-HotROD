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

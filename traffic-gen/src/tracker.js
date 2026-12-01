// src/tracker.js
export function createTracker({ maxInFlight, historyLimit = 20 } = {}) {
  if (!Number.isFinite(maxInFlight) || maxInFlight <= 0) {
    throw new Error('maxInFlight must be a positive number');
  }

  let inFlight = 0;
  const scenarioState = new Map(); // id -> { active, runId, mode, startedAt, sent, errors, lastError }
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
    markStart: (id, { runId, mode, clean }) => {
      scenarioState.set(id, {
        active: true,
        runId,
        mode,
        clean: Boolean(clean),
        startedAt: new Date().toISOString(),
        sent: 0,
        errors: 0,
        lastError: null,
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
    setError: (id, errorCode) => {
      const cur = scenarioState.get(id);
      if (cur) scenarioState.set(id, { ...cur, lastError: errorCode });
    },
    clearError: (id) => {
      const cur = scenarioState.get(id);
      if (cur && cur.lastError) scenarioState.set(id, { ...cur, lastError: null });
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

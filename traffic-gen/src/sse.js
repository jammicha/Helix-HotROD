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
        ? { active: st.active, mode: st.mode, clean: !!st.clean, run_id: st.runId, sent: st.sent, errors: st.errors, started_at: st.startedAt, last_error: st.lastError || null }
        : { active: false, mode: scenarios[id].mode, clean: false };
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
        jaeger_url: jaegerUrlFor(h.scenarioId, h.runId),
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

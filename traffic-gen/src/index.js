// src/index.js
import { startOtel } from './otel.js';
startOtel(); // MUST be first

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scenarios, SCENARIO_IDS, getScenario } from './scenarios.js';
import { createTracker } from './tracker.js';
import { createRunner } from './runner.js';
import { createSseBroadcaster } from './sse.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOTROD_URL = process.env.HOTROD_URL || 'http://hotrod:8080';
const MAX_IN_FLIGHT = Number(process.env.MAX_IN_FLIGHT || 100);
const JAEGER_UI = process.env.JAEGER_UI || 'http://localhost:16686';

const tracker = createTracker({ maxInFlight: MAX_IN_FLIGHT });
const runner = createRunner({ tracker, hotrodUrl: HOTROD_URL });
const sse = createSseBroadcaster({ tracker, scenarios, jaegerUrlFor });

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.get('/api/config', (_req, res) => res.json({ jaegerUi: JAEGER_UI }));

app.get('/api/status', (req, res) => sse.addClient(req, res));

app.get('/api/scenarios', (_req, res) => {
  res.json(SCENARIO_IDS.map((id) => {
    const s = scenarios[id];
    return { id: s.id, name: s.name, description: s.description, mode: s.mode, defaults: s.defaults };
  }));
});

app.post('/api/scenarios/:id/run', async (req, res) => {
  let scenario;
  try { scenario = getScenario(req.params.id); }
  catch (e) { return res.status(404).json({ error: e.message }); }
  try {
    const result = await runner.run(scenario, req.body || {});
    if (result.runId) result.jaeger_url = jaegerUrlFor(scenario.id);
    sse.schedule();
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/scenarios/:id/stop', (req, res) => {
  const r = runner.stop(req.params.id);
  sse.schedule();
  res.json(r);
});

app.post('/api/stop-all', (_req, res) => {
  const r = runner.stopAll();
  sse.schedule();
  res.json(r);
});

function jaegerUrlFor(scenarioId) {
  const lookback = '1h';
  return `${JAEGER_UI}/search?service=traffic-generator&tags=${encodeURIComponent(JSON.stringify({ 'scenario.id': scenarioId }))}&lookback=${lookback}`;
}

// 1Hz heartbeat. Fires when scenarios are running (so live counters tick) AND
// also fires one extra frame whenever the active-count CHANGES — so a
// sustained scenario whose duration timer just expired (no inbound request to
// piggyback an SSE schedule on) still pushes a final frame to flip its UI
// toggle off.
let prevActiveCount = 0;
setInterval(() => {
  const cur = runner.activeIds().length;
  if (cur > 0 || cur !== prevActiveCount) sse.schedule();
  prevActiveCount = cur;
}, 1000);

app.listen(PORT, () => console.log(`traffic-gen listening on :${PORT}`));

export { app, tracker, runner }; // for tests if needed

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
import { listExporters, toggleExporter, saveExporter, removeExporter, probeExporters } from './exporters.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8080);
const HOTROD_URL = process.env.HOTROD_URL || 'http://hotrod:8080';
const MAX_IN_FLIGHT = Number(process.env.MAX_IN_FLIGHT || 100);
const JAEGER_UI = process.env.JAEGER_UI || 'http://localhost:16686';
// Where a human can look at the processed metrics. In docker-compose this is
// the collector's Prometheus exporter; override for other topologies.
const METRICS_UI = process.env.METRICS_UI_URL || 'http://localhost:8889/metrics';
const OTLP_ENDPOINT = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318').replace(/\/$/, '');

const tracker = createTracker({ maxInFlight: MAX_IN_FLIGHT });
const runner = createRunner({ tracker, hotrodUrl: HOTROD_URL });
const sse = createSseBroadcaster({ tracker, scenarios, jaegerUrlFor });

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

app.get('/api/config', (_req, res) => res.json({
  jaegerUi: JAEGER_UI,
  metricsUi: METRICS_UI,
  otlpEndpoint: OTLP_ENDPOINT,
}));

app.get('/api/exporters', (_req, res) => {
  try {
    res.json(listExporters());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/exporters/toggle', async (req, res) => {
  const { id, enabled, signals } = req.body || {};
  if (!id || (typeof enabled !== 'boolean' && !Array.isArray(signals))) {
    return res.status(400).json({ error: 'id (string) and either enabled (boolean) or signals (array) are required' });
  }
  try {
    const result = await toggleExporter({ id, enabled, signals });
    res.json(result);
  } catch (err) {
    res.status(err.message.startsWith('Unknown exporter') ? 404 : 500).json({ error: err.message });
  }
});

app.post('/api/exporters/save', async (req, res) => {
  const { id, endpoint, source, apiKey, signals } = req.body || {};
  try {
    const result = await saveExporter({ id, endpoint, source, apiKey, signals });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/exporters/delete', async (req, res) => {
  const { id } = req.body || {};
  if (!id) return res.status(400).json({ error: 'id is required' });
  try {
    const result = await removeExporter({ id });
    res.json(result);
  } catch (err) {
    res.status(err.message.startsWith('Unknown exporter') ? 404 : 400).json({ error: err.message });
  }
});

app.post('/api/exporters/probe', async (req, res) => {
  const { id } = req.body || {};
  try {
    const probes = await probeExporters({ id });
    res.json({ probes });
  } catch (err) {
    res.status(err.message.startsWith('Unknown exporter') ? 404 : 500).json({ error: err.message });
  }
});

// Probes the OTLP/HTTP endpoint so the UI can show whether the collector is
// actually accepting telemetry. Any HTTP response (even 405/415) proves the
// receiver is listening; only network errors / 5xx count as unhealthy.
app.get('/api/health/signals', async (_req, res) => {
  const started = Date.now();
  const collector = { ok: false, endpoint: OTLP_ENDPOINT, status: null, error: null, latency_ms: null };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1500);
  try {
    const r = await fetch(`${OTLP_ENDPOINT}/v1/traces`, { method: 'GET', signal: controller.signal });
    collector.status = r.status;
    collector.ok = r.status < 500;
  } catch (err) {
    collector.error = err.name === 'AbortError' ? 'timeout' : 'unreachable';
  } finally {
    clearTimeout(timer);
    collector.latency_ms = Date.now() - started;
  }
  res.json({ collector });
});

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
    if (result.runId) result.jaeger_url = jaegerUrlFor(scenario.id, result.runId);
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

// Build a Jaeger search URL. `scenario.run_id` is promoted to a span attribute
// on every hotrod span (baggage -> attribute processor), so including it
// isolates a single run's traces instead of every run of that scenario.
function jaegerUrlFor(scenarioId, runId) {
  const lookback = '1h';
  const tags = { 'scenario.id': scenarioId };
  if (runId) tags['scenario.run_id'] = runId;
  return `${JAEGER_UI}/search?service=traffic-generator&tags=${encodeURIComponent(JSON.stringify(tags))}&lookback=${lookback}`;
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

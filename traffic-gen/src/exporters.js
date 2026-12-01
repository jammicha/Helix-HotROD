// src/exporters.js
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const DEFAULT_CONFIG_CANDIDATES = [
  process.env.HELIX_COLLECTOR_CONFIG,
  '/app/otel-collector-helix-config.yaml',
  path.resolve(__dirname, '../../otel-collector-helix-config.yaml'),
].filter(Boolean);

export const ALL_SIGNALS = ['traces', 'metrics', 'logs'];

export function resolveConfigPath(customPath) {
  if (customPath) return customPath;
  for (const candidate of DEFAULT_CONFIG_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return DEFAULT_CONFIG_CANDIDATES[0];
}

export function normalizeExporterId(rawId) {
  const trimmed = String(rawId || '').trim();
  if (!trimmed) throw new Error('Exporter ID is required');
  const fullId = trimmed.includes('/') ? trimmed : `otlphttp/${trimmed}`;
  if (!/^otlphttp\/[A-Za-z0-9_-]+$/.test(fullId)) {
    throw new Error('Exporter ID must be alphanumeric (e.g. bmchelix6 or otlphttp/bmchelix6)');
  }
  return fullId;
}

export function normalizeEndpointUrl(rawEndpoint) {
  let s = String(rawEndpoint || '').trim();
  if (!s) throw new Error('Tenant endpoint URL is required');
  if (!/^https?:\/\//i.test(s)) {
    s = `https://${s}`;
  }
  // Strip accidental OTLP signal paths and trailing slashes
  s = s.replace(/\/v1\/(traces|metrics|logs)\/?$/i, '').replace(/\/+$/, '');
  try {
    const parsed = new URL(s);
    if (!parsed.hostname) throw new Error('Invalid endpoint hostname');
  } catch {
    throw new Error(`Invalid endpoint URL: ${rawEndpoint}`);
  }
  return s;
}

function stripInlineComment(raw) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      return raw.slice(0, i).trim();
    }
  }
  return raw.trim();
}

function unquote(val) {
  const s = val.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseApiKeyInfo(rawKey) {
  if (!rawKey || rawKey.includes('<') || rawKey.includes('ENTER_YOUR')) {
    return {
      tenant_id: null,
      key_preview: 'placeholder',
      configured: false,
    };
  }
  const parts = rawKey.split('::');
  if (parts.length >= 3) {
    const [tenantId, accessKey] = parts;
    const preview = accessKey.length > 8
      ? `${accessKey.slice(0, 4)}…${accessKey.slice(-4)}`
      : accessKey;
    return {
      tenant_id: tenantId.trim(),
      key_preview: preview,
      configured: true,
    };
  }
  return {
    tenant_id: null,
    key_preview: rawKey.length > 8 ? `${rawKey.slice(0, 4)}…` : 'configured',
    configured: true,
  };
}

/**
 * Parses `otel-collector-helix-config.yaml` text into structured exporter and
 * pipeline definitions without losing any formatting for later in-place edits.
 */
export function parseHelixCollectorConfig(yamlText) {
  const lines = yamlText.split(/\r?\n/);
  let topSection = null;
  let currentExporter = null;
  let subSection = null; // 'headers' | 'sending_queue' | null
  let inPipelines = false;
  let currentPipeline = null;

  const exportersMap = new Map();
  const pipelines = new Map(); // pipelineName -> string[]

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.match(/^(\s*)/)[1].length;

    // Top-level keys (indent 0)
    if (indent === 0 && /^([A-Za-z0-9_-]+):\s*(?:#.*)?$/.test(line)) {
      topSection = line.match(/^([A-Za-z0-9_-]+):/)[1];
      currentExporter = null;
      subSection = null;
      inPipelines = false;
      currentPipeline = null;
      continue;
    }

    if (topSection === 'exporters') {
      // Exporter ID at indent 2, e.g. "  otlphttp/bmchelix5:"
      if (indent === 2 && /^([A-Za-z0-9_/-]+):\s*(?:#.*)?$/.test(trimmed)) {
        const id = trimmed.match(/^([A-Za-z0-9_/-]+):/)[1];
        currentExporter = {
          id,
          name: id.includes('/') ? id.split('/').slice(1).join('/') : id,
          type: id.includes('/') ? id.split('/')[0] : id,
          endpoint: '',
          source: '',
          apiKey: '',
          sendingQueue: { enabled: true, num_consumers: 2, queue_size: 1000 },
        };
        exportersMap.set(id, currentExporter);
        subSection = null;
        continue;
      }

      if (currentExporter && indent === 4) {
        if (/^headers:\s*(?:#.*)?$/.test(trimmed)) {
          subSection = 'headers';
          continue;
        }
        if (/^sending_queue:\s*(?:#.*)?$/.test(trimmed)) {
          subSection = 'sending_queue';
          continue;
        }
        subSection = null;
        const m = trimmed.match(/^([A-Za-z0-9_.-]+):\s*(.+)$/);
        if (m && m[1] === 'endpoint') {
          currentExporter.endpoint = unquote(stripInlineComment(m[2]));
        }
        continue;
      }

      if (currentExporter && subSection === 'headers' && indent >= 6) {
        const m = trimmed.match(/^([A-Za-z0-9_.-]+):\s*(.+)$/);
        if (m) {
          const headerName = m[1].toLowerCase();
          const headerVal = unquote(stripInlineComment(m[2]));
          if (headerName === 'x-source') currentExporter.source = headerVal;
          else if (headerName === 'x-api-key') currentExporter.apiKey = headerVal;
        }
        continue;
      }

      if (currentExporter && subSection === 'sending_queue' && indent >= 6) {
        const m = trimmed.match(/^([A-Za-z0-9_.-]+):\s*(.+)$/);
        if (m) {
          const key = m[1];
          const val = unquote(stripInlineComment(m[2]));
          if (key === 'enabled') currentExporter.sendingQueue.enabled = val !== 'false';
          else if (key === 'num_consumers') currentExporter.sendingQueue.num_consumers = Number(val) || 2;
          else if (key === 'queue_size') currentExporter.sendingQueue.queue_size = Number(val) || 1000;
        }
        continue;
      }
    }

    if (topSection === 'service') {
      if (indent === 2 && /^pipelines:\s*(?:#.*)?$/.test(trimmed)) {
        inPipelines = true;
        currentPipeline = null;
        continue;
      }
      if (indent === 2 && !/^pipelines:/.test(trimmed)) {
        inPipelines = false;
        currentPipeline = null;
        continue;
      }
      if (inPipelines && indent === 4 && /^([A-Za-z0-9_/-]+):\s*(?:#.*)?$/.test(trimmed)) {
        currentPipeline = trimmed.match(/^([A-Za-z0-9_/-]+):/)[1];
        if (!pipelines.has(currentPipeline)) pipelines.set(currentPipeline, []);
        continue;
      }
      if (inPipelines && currentPipeline && indent >= 6) {
        const m = trimmed.match(/^exporters:\s*\[([^\]]*)\]/);
        if (m) {
          const list = m[1]
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          pipelines.set(currentPipeline, list);
        }
      }
    }
  }

  const exporters = [];
  for (const exp of exportersMap.values()) {
    const activePipelines = [];
    const signals = [];
    for (const [pName, expList] of pipelines.entries()) {
      if (expList.includes(exp.id)) {
        activePipelines.push(pName);
        const signalName = pName.split('/')[0];
        if (!signals.includes(signalName)) signals.push(signalName);
      }
    }

    const keyInfo = parseApiKeyInfo(exp.apiKey);
    let host = exp.endpoint;
    try {
      host = new URL(exp.endpoint).host;
    } catch {
      // keep raw endpoint if not a valid URL
    }

    exporters.push({
      id: exp.id,
      name: exp.name,
      type: exp.type,
      endpoint: exp.endpoint,
      host,
      source: exp.source || '—',
      tenant_id: keyInfo.tenant_id,
      key_preview: keyInfo.key_preview,
      configured: keyInfo.configured,
      enabled: activePipelines.length > 0,
      signals,
      pipelines: activePipelines,
      sending_queue: exp.sendingQueue,
      // Kept private for server-side probing; stripped before sending to browser
      _apiKey: exp.apiKey,
    });
  }

  return { exporters, pipelines: Object.fromEntries(pipelines) };
}

/**
 * Updates `exporters: [...]` lists inside `service.pipelines` per signal
 * (`traces`, `metrics`, `logs`) while preserving comments and base exporters.
 */
export function updateExporterSignalsInYaml(yamlText, exporterId, activeSignals, { skipExistCheck = false } = {}) {
  if (!skipExistCheck) {
    const parsed = parseHelixCollectorConfig(yamlText);
    const knownIds = parsed.exporters.map((e) => e.id);
    if (!knownIds.includes(exporterId)) {
      throw new Error(`Unknown exporter: ${exporterId}`);
    }
  }

  const normalizedSignals = new Set(
    (activeSignals || []).map((s) => String(s).toLowerCase().trim()).filter((s) => ALL_SIGNALS.includes(s))
  );

  const lines = yamlText.split(/\r?\n/);
  let topSection = null;
  let inPipelines = false;
  let currentPipeline = null;

  const updatedLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;

    const indent = line.match(/^(\s*)/)[1].length;
    if (indent === 0 && /^([A-Za-z0-9_-]+):\s*(?:#.*)?$/.test(line)) {
      topSection = line.match(/^([A-Za-z0-9_-]+):/)[1];
      inPipelines = false;
      currentPipeline = null;
      return line;
    }

    if (topSection === 'service') {
      if (indent === 2 && /^pipelines:\s*(?:#.*)?$/.test(trimmed)) {
        inPipelines = true;
        currentPipeline = null;
        return line;
      }
      if (indent === 2 && !/^pipelines:/.test(trimmed)) {
        inPipelines = false;
        currentPipeline = null;
        return line;
      }
      if (inPipelines && indent === 4 && /^([A-Za-z0-9_/-]+):\s*(?:#.*)?$/.test(trimmed)) {
        currentPipeline = trimmed.match(/^([A-Za-z0-9_/-]+):/)[1];
        return line;
      }
      if (inPipelines && currentPipeline && indent >= 6) {
        const m = line.match(/^(\s*exporters:\s*\[)([^\]]*)(\].*)$/);
        if (m) {
          const [, prefix, inner, suffix] = m;
          const current = inner
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);

          const pipelineSignal = currentPipeline.split('/')[0];
          const shouldInclude = normalizedSignals.has(pipelineSignal);

          let next;
          if (shouldInclude) {
            next = current.includes(exporterId) ? current : [...current, exporterId];
          } else {
            next = current.filter((item) => item !== exporterId);
          }
          return `${prefix}${next.join(', ')}${suffix}`;
        }
      }
    }

    return line;
  });

  return updatedLines.join('\n');
}

export function updateExporterInYaml(yamlText, exporterId, enabled) {
  return updateExporterSignalsInYaml(
    yamlText,
    exporterId,
    enabled ? ALL_SIGNALS : []
  );
}

function formatYamlScalar(value) {
  const s = String(value ?? '').trim();
  if (/[:#[\]{}&*!|>'"%@`]/.test(s) && !s.includes('::') && !/^https?:\/\//i.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

function buildExporterYamlBlock({ id, endpoint, source, apiKey, sendingQueue }) {
  const sq = sendingQueue || { enabled: true, num_consumers: 2, queue_size: 1000 };
  const cleanSource = String(source || 'HotRod').trim() || 'HotRod';
  const cleanKey = String(apiKey || '<YOUR_API_KEY_HERE>').trim() || '<YOUR_API_KEY_HERE>';
  return [
    `  ${id}:`,
    `    endpoint: ${endpoint}`,
    `    headers:`,
    `      X-Api-Key: ${cleanKey}`,
    `      X-Source: ${formatYamlScalar(cleanSource)}`,
    `    sending_queue:`,
    `      enabled: ${sq.enabled !== false}`,
    `      num_consumers: ${sq.num_consumers || 2}`,
    `      queue_size: ${sq.queue_size || 1000}`,
  ];
}

function findExporterBlockRange(lines, exporterId) {
  let inExporters = false;
  let startIdx = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = line.match(/^(\s*)/)[1].length;
    if (indent === 0 && /^([A-Za-z0-9_-]+):\s*(?:#.*)?$/.test(line)) {
      const section = line.match(/^([A-Za-z0-9_-]+):/)[1];
      if (startIdx !== -1) {
        return { startIdx, endIdx: i };
      }
      inExporters = section === 'exporters';
      continue;
    }

    if (inExporters && indent === 2 && /^([A-Za-z0-9_/-]+):\s*(?:#.*)?$/.test(trimmed)) {
      const id = trimmed.match(/^([A-Za-z0-9_/-]+):/)[1];
      if (startIdx !== -1) {
        return { startIdx, endIdx: i };
      }
      if (id === exporterId) {
        startIdx = i;
      }
    }
  }

  if (startIdx !== -1) {
    return { startIdx, endIdx: lines.length };
  }
  return null;
}

/**
 * Creates a new exporter or updates an existing exporter block in `otel-collector-helix-config.yaml`
 * and updates its active signal pipelines (`traces`, `metrics`, `logs`).
 */
export function upsertExporterInYaml(yamlText, { id, endpoint, source, apiKey, signals }) {
  const fullId = normalizeExporterId(id);
  const cleanEndpoint = normalizeEndpointUrl(endpoint);
  const cleanSource = String(source || 'HotRod').trim() || 'HotRod';
  const activeSignals = Array.isArray(signals) ? signals : ALL_SIGNALS;

  const parsed = parseHelixCollectorConfig(yamlText);
  const existing = parsed.exporters.find((e) => e.id === fullId);

  const resolvedApiKey = (apiKey && String(apiKey).trim())
    ? String(apiKey).trim()
    : (existing?._apiKey || '<YOUR_API_KEY_HERE>');

  const blockLines = buildExporterYamlBlock({
    id: fullId,
    endpoint: cleanEndpoint,
    source: cleanSource,
    apiKey: resolvedApiKey,
    sendingQueue: existing?.sending_queue,
  });

  const lines = yamlText.split(/\r?\n/);
  const range = findExporterBlockRange(lines, fullId);

  let nextLines;
  if (range) {
    nextLines = [
      ...lines.slice(0, range.startIdx),
      ...blockLines,
      ...lines.slice(range.endIdx),
    ];
  } else {
    // Insert at the end of `exporters:` section (just before `service:` or EOF)
    let insertIdx = lines.findIndex((l) => /^service:\s*(?:#.*)?$/.test(l));
    if (insertIdx === -1) insertIdx = lines.length;
    nextLines = [
      ...lines.slice(0, insertIdx),
      ...blockLines,
      ...lines.slice(insertIdx),
    ];
  }

  return updateExporterSignalsInYaml(nextLines.join('\n'), fullId, activeSignals, { skipExistCheck: true });
}

export function deleteExporterInYaml(yamlText, exporterId) {
  const fullId = normalizeExporterId(exporterId);
  const parsed = parseHelixCollectorConfig(yamlText);
  if (!parsed.exporters.some((e) => e.id === fullId)) {
    throw new Error(`Unknown exporter: ${fullId}`);
  }

  // First remove from all pipelines
  const withoutPipelines = updateExporterSignalsInYaml(yamlText, fullId, []);
  const lines = withoutPipelines.split(/\r?\n/);
  const range = findExporterBlockRange(lines, fullId);
  if (!range) return withoutPipelines;

  const nextLines = [
    ...lines.slice(0, range.startIdx),
    ...lines.slice(range.endIdx),
  ];
  return nextLines.join('\n');
}

export function sanitizeExporterForClient(exp) {
  const { _apiKey, ...rest } = exp;
  return rest;
}

export function listExporters(customPath) {
  const configPath = resolveConfigPath(customPath);
  const raw = fs.readFileSync(configPath, 'utf8');
  const { exporters } = parseHelixCollectorConfig(raw);
  return {
    configPath,
    exporters: exporters.map(sanitizeExporterForClient),
  };
}

/**
 * Sends SIGHUP to the running `otel-collector` container via `/var/run/docker.sock`
 * so OpenTelemetry Collector hot-reloads its configuration in-process.
 */
export async function reloadCollectorContainer({ socketPath = '/var/run/docker.sock' } = {}) {
  if (!fs.existsSync(socketPath)) {
    return { reloaded: false, reason: 'docker_socket_unavailable' };
  }

  const dockerRequest = (method, reqPath) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { socketPath, path: reqPath, method, headers: { Host: 'localhost' } },
        (res) => {
          let body = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => { body += chunk; });
          res.on('end', () => resolve({ statusCode: res.statusCode, body }));
        }
      );
      req.on('error', reject);
      req.setTimeout(3000, () => req.destroy(new Error('docker_socket_timeout')));
      req.end();
    });

  try {
    const filters = encodeURIComponent(JSON.stringify({
      label: ['com.docker.compose.service=otel-collector'],
      status: ['running'],
    }));
    const listRes = await dockerRequest('GET', `/containers/json?filters=${filters}`);
    let containerId = null;
    if (listRes.statusCode === 200) {
      const containers = JSON.parse(listRes.body || '[]');
      if (containers.length > 0) containerId = containers[0].Id;
    }
    if (!containerId) {
      containerId = 'helix-hotrod-otel-collector-1';
    }
    const killRes = await dockerRequest('POST', `/containers/${containerId}/kill?signal=HUP`);
    if (killRes.statusCode === 204 || killRes.statusCode === 200) {
      return { reloaded: true, method: 'SIGHUP', container: containerId };
    }
    return { reloaded: false, reason: `docker_kill_status_${killRes.statusCode}` };
  } catch (err) {
    return { reloaded: false, reason: err.message };
  }
}

export async function toggleExporter({ id, enabled, signals, customPath, skipReload = false }) {
  const configPath = resolveConfigPath(customPath);
  const raw = fs.readFileSync(configPath, 'utf8');
  const updatedYaml = Array.isArray(signals)
    ? updateExporterSignalsInYaml(raw, id, signals)
    : updateExporterInYaml(raw, id, Boolean(enabled));
  // Write in-place so the file's inode is preserved across Docker bind mounts.
  fs.writeFileSync(configPath, updatedYaml, 'utf8');

  const reload = skipReload ? { reloaded: false, reason: 'skipped' } : await reloadCollectorContainer();
  const { exporters } = parseHelixCollectorConfig(updatedYaml);
  return {
    exporters: exporters.map(sanitizeExporterForClient),
    reload,
  };
}

export async function saveExporter({ id, endpoint, source, apiKey, signals, customPath, skipReload = false }) {
  const configPath = resolveConfigPath(customPath);
  const raw = fs.readFileSync(configPath, 'utf8');
  const fullId = normalizeExporterId(id);
  const updatedYaml = upsertExporterInYaml(raw, {
    id: fullId,
    endpoint,
    source,
    apiKey,
    signals,
  });
  fs.writeFileSync(configPath, updatedYaml, 'utf8');

  const reload = skipReload ? { reloaded: false, reason: 'skipped' } : await reloadCollectorContainer();
  const { exporters } = parseHelixCollectorConfig(updatedYaml);
  return {
    exporterId: fullId,
    exporters: exporters.map(sanitizeExporterForClient),
    reload,
  };
}

export async function removeExporter({ id, customPath, skipReload = false }) {
  const configPath = resolveConfigPath(customPath);
  const raw = fs.readFileSync(configPath, 'utf8');
  const fullId = normalizeExporterId(id);
  const updatedYaml = deleteExporterInYaml(raw, fullId);
  fs.writeFileSync(configPath, updatedYaml, 'utf8');

  const reload = skipReload ? { reloaded: false, reason: 'skipped' } : await reloadCollectorContainer();
  const { exporters } = parseHelixCollectorConfig(updatedYaml);
  return {
    exporterId: fullId,
    exporters: exporters.map(sanitizeExporterForClient),
    reload,
  };
}

/**
 * Probes an exporter endpoint with an empty OTLP protobuf request to verify
 * reachability and API key authentication without ingesting any spans.
 */
export async function probeExporterEndpoint(exporter, { timeoutMs = 3500 } = {}) {
  if (!exporter.endpoint) {
    return { id: exporter.id, ok: false, status: null, error: 'missing_endpoint', latency_ms: 0 };
  }
  if (!exporter.configured) {
    return { id: exporter.id, ok: false, status: null, error: 'placeholder_api_key', latency_ms: 0 };
  }

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url = `${exporter.endpoint.replace(/\/$/, '')}/v1/traces`;

  try {
    const headers = {
      'Content-Type': 'application/x-protobuf',
    };
    if (exporter.source && exporter.source !== '—') headers['X-Source'] = exporter.source;
    if (exporter._apiKey) headers['X-Api-Key'] = exporter._apiKey;

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: new Uint8Array(0),
      signal: controller.signal,
    });
    const ok = res.status >= 200 && res.status < 300;
    return {
      id: exporter.id,
      ok,
      status: res.status,
      error: ok ? null : `HTTP ${res.status}`,
      latency_ms: Date.now() - started,
    };
  } catch (err) {
    return {
      id: exporter.id,
      ok: false,
      status: null,
      error: err.name === 'AbortError' ? 'timeout' : 'unreachable',
      latency_ms: Date.now() - started,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeExporters({ id, customPath } = {}) {
  const configPath = resolveConfigPath(customPath);
  const raw = fs.readFileSync(configPath, 'utf8');
  const { exporters } = parseHelixCollectorConfig(raw);
  const targets = id ? exporters.filter((e) => e.id === id) : exporters;
  if (id && targets.length === 0) {
    throw new Error(`Unknown exporter: ${id}`);
  }
  const results = await Promise.all(targets.map((exp) => probeExporterEndpoint(exp)));
  return Object.fromEntries(results.map((r) => [r.id, r]));
}

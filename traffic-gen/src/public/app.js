// public/app.js
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

// Set theme early to avoid flashing
const savedTheme = localStorage.getItem('tg.theme');
const systemTheme = window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
document.documentElement.setAttribute('data-theme', savedTheme || systemTheme);

let state = { scenarios: {}, in_flight: 0, max_in_flight: 100, history: [] };
let catalog = [];   // [{ id, name, description, mode, defaults }]
let exportersList = []; // [{ id, name, endpoint, host, source, tenant_id, key_preview, configured, enabled, signals }]
let exporterProbes = {}; // { [id]: { ok, status, latency_ms, error, checking } }
let openDrawerFor = null;
let editingExporterId = null;
let jaegerUi = 'http://localhost:16686';
let metricsUi = '';

async function bootstrap() {
  try {
    const config = await fetch('/api/config').then((r) => r.json());
    jaegerUi = config.jaegerUi;
    metricsUi = config.metricsUi;
    const jaegerLink = $('#jaeger-link');
    if (jaegerLink) jaegerLink.href = jaegerUi;
    const metricsLink = $('#metrics-link');
    if (metricsLink && metricsUi) {
      metricsLink.href = metricsUi;
      metricsLink.hidden = false;
    }
  } catch (e) {
    console.error('Failed to load config', e);
  }
  catalog = await fetch('/api/scenarios').then((r) => r.json());
  renderTable();
  await loadExporters();
  subscribeSSE();
  wireGlobalControls();
  refreshSignalHealth();
  setInterval(refreshSignalHealth, 10000);
}

// Reflects whether the OTLP collector is actually accepting telemetry, so an
// operator can tell "traces are missing" from "nothing is being exported".
async function refreshSignalHealth() {
  const el = $('#collector-status');
  if (!el) return;
  try {
    const { collector } = await fetch('/api/health/signals').then((r) => r.json());
    const ok = Boolean(collector?.ok);
    el.classList.toggle('ok', ok);
    el.classList.toggle('down', !ok);
    el.title = ok
      ? `OTLP collector reachable at ${collector.endpoint} (${collector.latency_ms} ms)`
      : `OTLP collector unreachable at ${collector.endpoint}${collector?.error ? ` (${collector.error})` : ''}`;
  } catch {
    el.classList.remove('ok');
    el.classList.add('down');
    el.title = 'Could not check collector health';
  }
}

function subscribeSSE() {
  const es = new EventSource('/api/status');
  es.addEventListener('status', (e) => {
    state = JSON.parse(e.data);
    renderTable();
    renderHeader();
    updateUnreachableBanner();
    if (openDrawerFor) renderDrawerHistory(openDrawerFor);
  });
  es.onerror = () => console.warn('SSE disconnected, browser will retry');
}

function wireGlobalControls() {
  $('#stop-all').addEventListener('click', async () => {
    await fetch('/api/stop-all', { method: 'POST' });
    showToast('Stopping all running load generators...', 'info');
  });
  $('#drawer-close').addEventListener('click', closeDrawer);
  const probeAllBtn = $('#probe-all-exporters');
  if (probeAllBtn) {
    probeAllBtn.addEventListener('click', () => runExporterProbe());
  }
  const newExpBtn = $('#new-exporter-btn');
  if (newExpBtn) {
    newExpBtn.addEventListener('click', () => openExporterDrawer(null));
  }
  const expDrawerClose = $('#exporter-drawer-close');
  if (expDrawerClose) {
    expDrawerClose.addEventListener('click', closeExporterDrawer);
  }
  const expKeyToggle = $('#exp-apikey-toggle');
  if (expKeyToggle) {
    expKeyToggle.addEventListener('click', () => {
      const inp = $('#exp-apikey');
      if (!inp) return;
      const isPw = inp.type === 'password';
      inp.type = isPw ? 'text' : 'password';
      expKeyToggle.textContent = isPw ? 'Hide' : 'Show';
    });
  }
  const expForm = $('#exporter-form');
  if (expForm) {
    expForm.addEventListener('submit', handleSaveExporterForm);
  }
  const expDeleteBtn = $('#exp-delete-btn');
  if (expDeleteBtn) {
    expDeleteBtn.addEventListener('click', handleDeleteExporter);
  }

  // Global Clean mode — sends tg.clean=1 on every new run regardless of the
  // scenario's own default, so clean and faulty traffic can be compared.
  const cleanBox = $('#clean-mode');
  if (cleanBox) {
    const applyClean = (on) => {
      cleanBox.checked = on;
      document.body.classList.toggle('clean-mode', on);
    };
    applyClean(localStorage.getItem('tg.clean') === '1');
    cleanBox.addEventListener('change', (ev) => {
      applyClean(ev.target.checked);
      localStorage.setItem('tg.clean', ev.target.checked ? '1' : '0');
      showToast(
        ev.target.checked
          ? 'Clean mode ON — new runs send tg.clean=1 baggage'
          : 'Clean mode OFF — scenarios use their own fault profile',
        'info'
      );
    });
  }

  // Advanced toggle — adds body.advanced to reveal hidden columns
  const advancedBox = $('#advanced');
  // Restore from localStorage
  if (localStorage.getItem('tg.advanced') === '1') {
    advancedBox.checked = true;
    document.body.classList.add('advanced');
  }
  advancedBox.addEventListener('change', (ev) => {
    document.body.classList.toggle('advanced', ev.target.checked);
    localStorage.setItem('tg.advanced', ev.target.checked ? '1' : '0');
  });

  // Theme toggle
  const themeBtn = $('#theme-toggle');
  const updateThemeBtn = () => {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    themeBtn.innerHTML = currentTheme === 'light' 
      ? `<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" style="vertical-align: middle;"><path stroke-linecap="round" stroke-linejoin="round" d="M20.354 15.354A9 9 0 018.646 3.646 9.003 9.003 0 0012 21a9.003 9.003 0 008.354-5.646z"></path></svg>` 
      : `<svg width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" viewBox="0 0 24 24" style="vertical-align: middle;"><path stroke-linecap="round" stroke-linejoin="round" d="M12 3v1m0 16v1m9-9h-1M4 12H3m15.364-6.364l-.707.707M6.364 17.636l-.707.707M18.364 17.636l-.707-.707M6.364 6.364l-.707-.707M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path></svg>`;
    themeBtn.title = currentTheme === 'light' ? 'Switch to Dark Theme' : 'Switch to Light Theme';
  };
  updateThemeBtn();
  themeBtn.addEventListener('click', () => {
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    const newTheme = currentTheme === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', newTheme);
    localStorage.setItem('tg.theme', newTheme);
    updateThemeBtn();
  });
}

function renderHeader() {
  const el = $('#in-flight');
  el.textContent = `${state.in_flight} / ${state.max_in_flight} in flight`;
  el.classList.toggle('warn', state.in_flight >= state.max_in_flight * 0.8 && state.in_flight < state.max_in_flight);
  el.classList.toggle('cap', state.in_flight >= state.max_in_flight);
}

function renderTable() {
  const activeScenarios = [];
  const inactiveScenarios = [];
  for (const s of catalog) {
    const st = state.scenarios?.[s.id] || { active: false };
    if (st.active) {
      activeScenarios.push(s);
    } else {
      inactiveScenarios.push(s);
    }
  }

  // Update counts
  $('#active-count').textContent = activeScenarios.length;
  $('#inactive-count').textContent = inactiveScenarios.length;

  // Active section container logic
  const activeContainer = $('#active-content');
  activeContainer.innerHTML = '';
  activeContainer.appendChild(
    renderTableTemplate(
      activeScenarios,
      'No active scenarios. Toggle a sustained flow or fire a burst below to generate trace traffic.'
    )
  );

  // Available section container logic
  const inactiveContainer = $('#inactive-content');
  inactiveContainer.innerHTML = '';
  inactiveContainer.appendChild(
    renderTableTemplate(
      inactiveScenarios,
      'All scenarios are currently active.'
    )
  );

  renderHeader();
}

function renderTableTemplate(scenariosList, emptyMessage) {
  if (scenariosList.length === 0) {
    const card = document.createElement('div');
    card.className = 'empty-bucket-card';
    card.innerHTML = `
      <div class="empty-icon">
        <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.8" style="vertical-align: middle;">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 17v-2m3 2v-4m3 4v-6m2 10H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
      </div>
      <p class="empty-text">${emptyMessage}</p>
    `;
    return card;
  }

  const table = document.createElement('table');
  table.className = 'scenarios-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Scenario</th>
        <th>Active</th>
        <th>Mode</th>
        <th>Knobs</th>
        <th class="advanced-only">Run ID</th>
        <th>Activity</th>
        <th>Last run</th>
        <th class="advanced-only">Last error</th>
      </tr>
    </thead>
    <tbody class="scenario-rows"></tbody>
  `;
  const tbody = table.querySelector('.scenario-rows');
  for (const s of scenariosList) {
    tbody.appendChild(renderRow(s));
  }
  return table;
}


function renderRow(s) {
  const st = state.scenarios?.[s.id] || { active: false, mode: s.mode };
  const tr = document.createElement('tr');
  tr.dataset.id = s.id;
  if (st.active) tr.classList.add('active');
  tr.innerHTML = `
    <td class="cell-name">
      <div class="scenario-name"><a href="${jaegerUrl(s.id, st.active ? st.run_id : undefined)}" target="_blank" rel="noopener" data-stop>${escape(s.name)}</a></div>
      <div class="scenario-desc">${escape(s.description)}</div>
    </td>
    <td class="cell-active"><div class="cell-active-container"></div></td>
    <td class="cell-mode"><span class="mode-badge mode-${s.mode}">${escape(s.mode)}</span>${st.clean ? '<span class="clean-badge" title="tg.clean=1 — hotrod skips synthetic delays and the Redis flake">clean</span>' : ''}</td>
    <td class="cell-knobs">${renderKnobsSummary(s)}</td>
    <td class="cell-runid advanced-only">${renderRunId(s.id, st)}</td>
    <td class="cell-activity">${renderActivity(st, s.id)}</td>
    <td class="cell-last">${renderLast(s.id)}</td>
    <td class="cell-last-error advanced-only ${st.last_error ? 'has-error' : 'no-error'}">${escape(st.last_error || '—')}</td>
  `;
  const copyBtn = tr.querySelector('.runid-copy');
  if (copyBtn) {
    copyBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      copyRunId(copyBtn.dataset.runid);
    });
  }
  // active cell
  const cellActive = tr.querySelector('.cell-active .cell-active-container');
  if (s.mode === 'burst') {
    const btn = document.createElement('button');
    btn.className = 'fire-btn';
    btn.type = 'button';
    btn.textContent = 'Fire';
    btn.disabled = state.in_flight >= state.max_in_flight * 0.9;
    btn.addEventListener('click', (ev) => { ev.stopPropagation(); fireBurst(s.id); });
    cellActive.appendChild(btn);
  } else {
    const toggle = document.createElement('button');
    toggle.className = 'toggle' + (st.active ? ' on' : '');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(!!st.active));
    toggle.addEventListener('click', (ev) => { ev.stopPropagation(); st.active ? stopScenario(s.id) : startSustained(s.id); });
    cellActive.appendChild(toggle);
    if (st.active) {
      const pulse = document.createElement('span');
      pulse.className = 'pulse';
      cellActive.appendChild(pulse);
    }
  }
  // row click opens drawer (but ignore clicks on the action cell or the Jaeger link)
  tr.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-stop]')) return;
    if (ev.target.closest('.cell-active')) return;
    openDrawer(s);
  });
  return tr;
}

function renderActivity(st, scenarioId) {
  if (!st.active) return '<span class="dim">—</span>';
  const elapsed = formatElapsed(st.started_at);
  const sentCount = st.sent || 0;
  const errorCount = st.errors || 0;

  const elapsedBadge = elapsed ? `<span class="activity-elapsed" title="elapsed time">${elapsed}</span>` : '';
  const sentBadge = `<span class="activity-sent" title="requests sent">${sentCount} sent</span>`;
  const errorBadgeClass = errorCount > 0 ? 'activity-errors-active' : 'activity-errors-zero';
  const errorBadge = `<span class="activity-errors ${errorBadgeClass}" title="errors">${errorCount} errors</span>`;

  // Run-scoped trace link. `scenario.run_id` is a span attribute on every hop
  // (baggage -> attribute processor), so this isolates one run's traces.
  const runChip = st.run_id ? `
    <span class="runid-chip">
      <a class="runid-link" href="${jaegerUrl(scenarioId, st.run_id)}" target="_blank" rel="noopener" data-stop
         title="Open this run in Jaeger (filters on scenario.run_id)">run ${escape(st.run_id.slice(-8))}</a>
      <button class="runid-copy" type="button" data-runid="${escape(st.run_id)}" title="Copy full scenario.run_id">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <rect x="9" y="9" width="11" height="11" rx="2"></rect>
          <path d="M5 15V5a2 2 0 012-2h8"></path>
        </svg>
      </button>
    </span>` : '';

  return `<div class="activity-container">${elapsedBadge}${sentBadge}${errorBadge}${runChip}</div>`;
}

async function copyRunId(runId) {
  if (!runId) return;
  try {
    await navigator.clipboard.writeText(runId);
    showToast(`Copied run_id ${runId.slice(-8)}`, 'success');
  } catch {
    showToast('Could not copy run_id (clipboard blocked)', 'error');
  }
}

function formatElapsed(startedAtIso) {
  if (!startedAtIso) return '';
  const ms = Date.now() - new Date(startedAtIso).getTime();
  if (!isFinite(ms) || ms < 0) return '';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const remS = s % 60;
  if (m < 60) return remS ? `${m}m ${remS}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  return remM ? `${h}h ${remM}m` : `${h}h`;
}

function renderKnobsSummary(s) {
  const knobs = getSavedKnobs(s);
  const defaults = defaultKnobsFor(s);
  const overridden = Object.keys(knobs).some((k) => String(knobs[k]) !== String(defaults[k]));
  const rateUnit = localStorage.getItem('tg.unit') || 'rps';
  let str;
  if (s.mode === 'burst') {
    str = `${knobs.count} × c${knobs.concurrency}`;
  } else if (s.mode === 'sustained') {
    const dur = knobs.duration === 'forever' ? '∞' : formatDuration(knobs.duration);
    if (rateUnit === 'rpm') {
      const rpmVal = Math.round(knobs.rps * 60 * 100) / 100;
      str = `≤${rpmVal} rpm · ${dur}`;
    } else {
      str = `≤${knobs.rps} rps · ${dur}`;
    }
  } else if (s.mode === 'ramp') {
    if (rateUnit === 'rpm') {
      const baseRpm = Math.round(knobs.baseRps * 60 * 100) / 100;
      const maxRpm = Math.round(knobs.maxRps * 60 * 100) / 100;
      str = `${baseRpm}→${maxRpm} rpm / ${knobs.rampDuration}s`;
    } else {
      str = `${knobs.baseRps}→${knobs.maxRps} rps / ${knobs.rampDuration}s`;
    }
  } else {
    str = '';
  }
  const dot = overridden ? ' <span class="knob-modified" title="customized">●</span>' : '';
  return `${escape(str)}${dot}`;
}

function renderRunId(scenarioId, st) {
  // Prefer current run_id; fall back to most recent from history
  const runId = st.run_id || state.history.filter((h) => h.scenario_id === scenarioId).slice(-1)[0]?.run_id;
  if (!runId) return '<span class="dim">—</span>';
  return escape(runId.slice(-8));
}

function renderLast(scenarioId) {
  const last = state.history.filter((h) => h.scenario_id === scenarioId).slice(-1)[0];
  if (!last) return '<span class="dim">—</span>';
  return relativeTime(last.ended_at || last.started_at);
}

function relativeTime(iso) {
  if (!iso) return 'now';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (diffMs < 5000) return 'now';
  if (diffMs < 60_000) return `${Math.round(diffMs / 1000)}s ago`;
  if (diffMs < 3_600_000) return `${Math.round(diffMs / 60_000)}m ago`;
  return `${Math.round(diffMs / 3_600_000)}h ago`;
}

async function fireBurst(id) {
  const s = catalog.find((c) => c.id === id);
  const knobs = getSavedKnobs(s);
  const result = await postJson(`/api/scenarios/${id}/run`, { ...knobs, clean: isCleanMode() });
  if (result.status === 'cap_exceeded') {
    showToast(result.reason || 'Safety cap reached — burst request refused', 'error');
  } else {
    showToast(`Burst of ${knobs.count} fired for ${s.name}`, 'success');
  }
}

async function startSustained(id) {
  const s = catalog.find((c) => c.id === id);
  const knobs = getSavedKnobs(s);
  await postJson(`/api/scenarios/${id}/run`, { ...knobs, clean: isCleanMode() });
  showToast(`Sustained flow started for ${s.name}`, 'success');
}

async function stopScenario(id) {
  const s = catalog.find((c) => c.id === id);
  await fetch(`/api/scenarios/${id}/stop`, { method: 'POST' });
  showToast(`Stopped ${s.name} flow`, 'info');
}

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return res.json();
}

function showToast(msg, type = 'info') {
  const container = $('#toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  
  // SVG Icon based on type
  let iconSvg = '';
  if (type === 'success') {
    iconSvg = `<svg class="toast-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align: middle;"><path stroke-linecap="round" stroke-linejoin="round" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>`;
  } else if (type === 'error') {
    iconSvg = `<svg class="toast-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align: middle;"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>`;
  } else {
    // info
    iconSvg = `<svg class="toast-svg-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align: middle;"><path stroke-linecap="round" stroke-linejoin="round" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>`;
  }

  toast.innerHTML = `
    <span class="toast-icon">${iconSvg}</span>
    <span class="toast-message">${escape(msg)}</span>
    <button class="toast-close" type="button">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align: middle;"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
    </button>
  `;

  // Append toast
  container.appendChild(toast);

  // Close event listener
  toast.querySelector('.toast-close').addEventListener('click', () => {
    removeToast(toast);
  });

  // Auto remove after 4 seconds
  setTimeout(() => {
    removeToast(toast);
  }, 4000);
}

function removeToast(toast) {
  toast.classList.add('toast-exit');
  // Wait for slide-out/fade animation to complete before removing from DOM
  toast.addEventListener('animationend', () => {
    toast.remove();
  });
}


function updateUnreachableBanner() {
  const el = $('#banner');
  // find any scenario with last_error set
  const unreachable = Object.entries(state.scenarios || {})
    .find(([, sc]) => sc.last_error === 'hotrod_unreachable');
  if (unreachable) {
    const [id] = unreachable;
    el.textContent = `Hotrod unreachable — ${id} stopped after 3 consecutive failures`;
    el.hidden = false;
  } else {
    // only hide if the banner is showing an unreachable message (don't clobber a toast)
    if (el.textContent.startsWith('Hotrod unreachable')) {
      el.hidden = true;
    }
  }
}

function escape(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' })[c]); }

function jaegerUrl(scenarioId, runId) {
  const tags = { 'scenario.id': scenarioId };
  if (runId) tags['scenario.run_id'] = runId;
  return `${jaegerUi}/search?service=traffic-generator&tags=${encodeURIComponent(JSON.stringify(tags))}&lookback=1h`;
}

function isCleanMode() {
  return Boolean($('#clean-mode')?.checked);
}

// Drawer
function openDrawer(s) {
  closeExporterDrawer();
  openDrawerFor = s;
  $('#drawer').hidden = false;
  $('#drawer-title').textContent = s.name;
  renderDrawerKnobs(s);
  renderDrawerHistory(s);
}

function closeDrawer() {
  openDrawerFor = null;
  $('#drawer').hidden = true;
}

function renderDrawerKnobs(s) {
  const form = $('#drawer-knobs');
  form.innerHTML = '';
  const fields = getSavedKnobs(s);
  const defaults = defaultKnobsFor(s);
  
  // Rate Unit setup (RPS vs RPM)
  const rateUnit = localStorage.getItem('tg.unit') || 'rps';
  if (s.mode === 'sustained' || s.mode === 'ramp') {
    const unitLabel = document.createElement('label');
    unitLabel.className = 'knob-rate-unit';
    unitLabel.innerHTML = `
      <span>Rate Unit</span>
      <div class="unit-toggle-group">
        <button type="button" class="unit-btn ${rateUnit === 'rps' ? 'active' : ''}" data-unit="rps">RPS</button>
        <button type="button" class="unit-btn ${rateUnit === 'rpm' ? 'active' : ''}" data-unit="rpm">RPM</button>
      </div>
    `;
    form.appendChild(unitLabel);

    unitLabel.querySelectorAll('.unit-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const newUnit = btn.dataset.unit;
        localStorage.setItem('tg.unit', newUnit);
        renderDrawerKnobs(s);
        renderTable(); // Update the main table unit labels immediately
      });
    });
  }

  for (const [k, v] of Object.entries(fields)) {
    const label = document.createElement('label');
    const isOverride = String(v) !== String(defaults[k]);
    const isDuration = k === 'duration';
    const isRateField = k === 'rps' || k === 'baseRps' || k === 'maxRps';

    // Format display values and field labels based on selected Rate Unit
    let displayValue = isDuration ? formatDuration(v) : String(v);
    if (isRateField && rateUnit === 'rpm' && typeof v === 'number') {
      displayValue = String(Math.round(v * 60 * 100) / 100);
    }

    let fieldDisplayName = k;
    if (k === 'rps') {
      fieldDisplayName = 'Request Rate';
    } else if (k === 'baseRps') {
      fieldDisplayName = 'Base Request Rate';
    } else if (k === 'maxRps') {
      fieldDisplayName = 'Max Request Rate';
    } else if (k === 'duration') {
      fieldDisplayName = 'Duration';
    } else if (k === 'rampDuration') {
      fieldDisplayName = 'Ramp Duration';
    } else if (k === 'count') {
      fieldDisplayName = 'Request Count';
    } else if (k === 'concurrency') {
      fieldDisplayName = 'Concurrency';
    } else if (k === 'delay') {
      fieldDisplayName = 'Synthetic Latency';
    } else if (k === 'errorRate') {
      fieldDisplayName = 'Error Rate';
    } else if (k === 'fluctuate') {
      fieldDisplayName = 'Fluctuate Throughput';
    }

    if (isRateField) {
      fieldDisplayName = `${fieldDisplayName} (${rateUnit.toUpperCase()})`;
    }

    const placeholder = isDuration ? 'forever, 30s, 5m, 1h' : '';
    if (k === 'fluctuate') {
      label.innerHTML = `
        <span>${escape(fieldDisplayName)}${isOverride ? ' <span class="knob-modified" title="customized">●</span>' : ''}</span>
        <div class="knob-switch-wrapper">
          <input type="checkbox" name="${escape(k)}" ${v ? 'checked' : ''} class="knob-switch-input">
          <span class="knob-switch-status"></span>
          <span class="knob-switch">
            <span class="slider"></span>
          </span>
        </div>
      `;
    } else {
      label.innerHTML = `
        <span>${escape(fieldDisplayName)}${isOverride ? ' <span class="knob-modified" title="customized">●</span>' : ''}</span>
        <input name="${escape(k)}" value="${escape(displayValue)}" placeholder="${escape(placeholder)}" autocomplete="off">
      `;
    }

    form.appendChild(label);
    const input = label.querySelector('input');
    if (isDuration) {
      // Small hint row underneath
      const hint = document.createElement('span');
      hint.className = 'knob-hint';
      hint.textContent = '"forever" or a value like 30s / 5m / 1h';
      label.appendChild(hint);
    } else if (k === 'delay') {
      const hint = document.createElement('span');
      hint.className = 'knob-hint';
      hint.textContent = 'inject synthetic latency (milliseconds)';
      label.appendChild(hint);
    } else if (k === 'errorRate') {
      const hint = document.createElement('span');
      hint.className = 'knob-hint';
      hint.textContent = 'inject synthetic failure rate (0 - 100%)';
      label.appendChild(hint);
    } else if (k === 'fluctuate') {
      const hint = document.createElement('span');
      hint.className = 'knob-hint';
      hint.textContent = 'fluctuate throughput dynamically to simulate realistic waves';
      label.appendChild(hint);
    }
    // Auto-save on change AND on blur
    const save = () => {
      let parsed;
      if (k === 'fluctuate') {
        parsed = input.checked;
      } else if (isDuration) {
        const raw = input.value;
        parsed = parseDuration(raw);
        if (parsed === null) {
          // Invalid — flash red, restore prior value
          flashInvalidIndicator(input);
          input.value = formatDuration(getSavedKnobs(s)[k]);
          return;
        }
      } else {
        const raw = input.value;
        const num = Number(raw);
        parsed = (raw === '' || isNaN(num)) ? raw : num;
      }

      // Convert back to RPS if rateUnit is RPM
      let finalVal = parsed;
      if (isRateField && rateUnit === 'rpm' && typeof parsed === 'number') {
        finalVal = parsed / 60;
      }

      saveKnob(s.id, k, finalVal);
      
      if (k === 'fluctuate') {
        // no value to set
      } else if (isDuration) {
        input.value = formatDuration(parsed);
      } else if (isRateField && rateUnit === 'rpm' && typeof parsed === 'number') {
        input.value = String(parsed); // keep RPM display value
      } else {
        input.value = String(parsed);
      }

      flashSavedIndicator(input);
      // Re-render the modified dot in the drawer
      const marker = label.querySelector('.knob-modified');
      const nowOverride = String(finalVal) !== String(defaults[k]);
      if (nowOverride && !marker) {
        label.querySelector('span').insertAdjacentHTML('beforeend', ' <span class="knob-modified" title="customized">●</span>');
      } else if (!nowOverride && marker) {
        marker.remove();
      }
      // Refresh the main table so the Knobs column reflects the new value
      // (otherwise it stays stale until the next SSE frame arrives).
      renderTable();
    };
    input.addEventListener('change', save);
    input.addEventListener('blur', save);
  }
  // Reset-to-defaults link (only if any override exists)
  const hasOverrides = Object.keys(fields).some((k) => String(fields[k]) !== String(defaults[k]));
  if (hasOverrides) {
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'knob-reset';
    reset.textContent = 'Reset to defaults';
    reset.addEventListener('click', () => {
      resetKnobs(s.id);
      renderDrawerKnobs(s);
      renderTable();
      showToast(`Reset knobs to defaults for ${s.name}`, 'info');
    });
    form.appendChild(reset);
  }
}

function defaultKnobsFor(s) {
  const modeDefaults = s.defaults?.[s.mode] || {};
  const base = {
    delay: modeDefaults.delay ?? 0,
    errorRate: modeDefaults.errorRate ?? 0
  };
  if (s.mode === 'burst') return { ...base, count: s.defaults.burst?.count ?? 10, concurrency: s.defaults.burst?.concurrency ?? 5 };
  if (s.mode === 'sustained') return { ...base, rps: s.defaults.sustained?.rps ?? 1, duration: s.defaults.sustained?.duration ?? 'forever', fluctuate: true };
  if (s.mode === 'ramp') return { ...base, baseRps: s.defaults.ramp?.baseRps ?? 1, maxRps: s.defaults.ramp?.maxRps ?? 50, rampDuration: s.defaults.ramp?.rampDuration ?? 60, fluctuate: true };
  return base;
}

function getSavedKnobs(s) {
  if (!s) return {};
  const defaults = defaultKnobsFor(s);
  try {
    const saved = JSON.parse(localStorage.getItem(`tg.knobs.${s.id}`) || '{}');
    return { ...defaults, ...saved };
  } catch {
    return defaults;
  }
}

function saveKnob(scenarioId, name, value) {
  try {
    const cur = JSON.parse(localStorage.getItem(`tg.knobs.${scenarioId}`) || '{}');
    cur[name] = value;
    localStorage.setItem(`tg.knobs.${scenarioId}`, JSON.stringify(cur));
  } catch (e) {
    console.warn('Could not save knob:', e);
  }
}

function resetKnobs(scenarioId) {
  try { localStorage.removeItem(`tg.knobs.${scenarioId}`); } catch {}
}

function flashSavedIndicator(input) {
  input.classList.add('knob-saved-flash');
  setTimeout(() => input.classList.remove('knob-saved-flash'), 600);
}

function flashInvalidIndicator(input) {
  input.classList.add('knob-invalid-flash');
  setTimeout(() => input.classList.remove('knob-invalid-flash'), 800);
}

// Accepts: "forever" / "" / "0" / "infinity" / "∞"  → 'forever'
//          "30s", "30 seconds", "30"                → 30
//          "5m", "5 min"                            → 300
//          "1h", "1 hour"                           → 3600
// Returns null on invalid input.
function parseDuration(s) {
  if (s == null) return 'forever';
  const t = String(s).trim().toLowerCase();
  if (t === '' || t === '0' || t === 'forever' || t === 'infinity' || t === '∞' || t === 'inf') return 'forever';
  const m = t.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!isFinite(n) || n <= 0) return 'forever';
  const u = m[2] || 's';
  if (u.startsWith('h')) return n * 3600;
  if (u.startsWith('m')) return n * 60;
  return n;
}

function formatDuration(d) {
  if (d === 'forever' || d == null) return 'forever';
  const n = Number(d);
  if (!isFinite(n) || n <= 0) return 'forever';
  if (n >= 3600 && n % 3600 === 0) return `${n / 3600}h`;
  if (n >= 60   && n % 60   === 0) return `${n / 60}m`;
  return `${n}s`;
}

function renderDrawerHistory(s) {
  const ul = $('#drawer-history');
  ul.innerHTML = '';
  const items = state.history.filter((h) => h.scenario_id === s.id).slice(-5).reverse();
  if (items.length === 0) {
    ul.innerHTML = '<li class="dim">no runs yet</li>';
    return;
  }
  for (const it of items) {
    const li = document.createElement('li');
    li.innerHTML = `<span>${it.run_id.slice(-8)}</span><a href="${it.jaeger_url || jaegerUrl(s.id, it.run_id)}" target="_blank" rel="noopener">Jaeger →</a>`;
    ul.appendChild(li);
  }
}

async function loadExporters() {
  try {
    const data = await fetch('/api/exporters').then((r) => r.json());
    exportersList = data.exporters || [];
    renderExporters();
    if (exportersList.length > 0) {
      runExporterProbe({ silent: true });
    }
  } catch (err) {
    console.error('Failed to load exporters', err);
  }
}

async function runExporterProbe({ id, silent = false } = {}) {
  const targets = id ? exportersList.filter((e) => e.id === id) : exportersList;
  for (const t of targets) {
    exporterProbes[t.id] = { ...(exporterProbes[t.id] || {}), checking: true };
  }
  renderExporters();

  const btn = $('#probe-all-exporters');
  if (!id && btn) {
    btn.disabled = true;
    btn.textContent = 'Verifying…';
  }

  try {
    const { probes } = await postJson('/api/exporters/probe', id ? { id } : {});
    if (probes) {
      for (const [expId, result] of Object.entries(probes)) {
        exporterProbes[expId] = { ...result, checking: false };
      }
    }
    if (!silent) {
      if (id) {
        const p = exporterProbes[id];
        showToast(
          p?.ok
            ? `${id} verified (HTTP ${p.status} · ${p.latency_ms}ms)`
            : `${id} check failed (${p?.error || 'unreachable'})`,
          p?.ok ? 'success' : 'error'
        );
      } else {
        const okCount = Object.values(probes || {}).filter((p) => p.ok).length;
        const total = Object.keys(probes || {}).length;
        showToast(
          `Verified ${okCount} / ${total} exporter endpoints`,
          okCount === total ? 'success' : 'info'
        );
      }
    }
  } catch (err) {
    for (const t of targets) {
      exporterProbes[t.id] = { ok: false, error: 'probe_failed', checking: false };
    }
    if (!silent) showToast(`Endpoint verification failed: ${err.message}`, 'error');
  } finally {
    if (!id && btn) {
      btn.disabled = false;
      btn.textContent = 'Verify Endpoints';
    }
    renderExporters();
  }
}

async function handleToggleExporter(exporter, customSignals = null) {
  const payload = { id: exporter.id };
  let actionDesc = '';
  if (Array.isArray(customSignals)) {
    payload.signals = customSignals;
    actionDesc = customSignals.length > 0
      ? `Updated ${exporter.name} signals (${customSignals.join(', ')})`
      : `Disabled all signals for ${exporter.name}`;
  } else {
    const nextEnabled = !exporter.enabled;
    payload.enabled = nextEnabled;
    actionDesc = `${nextEnabled ? 'Enabled' : 'Disabled'} exporting to ${exporter.name} (${exporter.host})`;
  }
  try {
    const res = await postJson('/api/exporters/toggle', payload);
    if (res.error) {
      showToast(`Failed to update ${exporter.id}: ${res.error}`, 'error');
      return;
    }
    exportersList = res.exporters || exportersList;
    renderExporters();
    const reloadSuffix = res.reload?.reloaded ? ' · collector hot-reloaded' : '';
    showToast(`${actionDesc}${reloadSuffix}`, 'success');
  } catch (err) {
    showToast(`Could not update exporter ${exporter.id}`, 'error');
  }
}

function suggestNextExporterId() {
  const used = new Set(exportersList.map((e) => e.id));
  let idx = exportersList.length + 1;
  while (used.has(`otlphttp/bmchelix${idx}`)) idx++;
  return `otlphttp/bmchelix${idx}`;
}

function openExporterDrawer(exporter = null) {
  closeDrawer();
  const drawer = $('#exporter-drawer');
  if (!drawer) return;

  const isEdit = Boolean(exporter);
  editingExporterId = isEdit ? exporter.id : null;
  $('#exporter-drawer-title').textContent = isEdit ? `Edit ${exporter.name}` : 'New Exporter';

  const idInput = $('#exp-id');
  const endpointInput = $('#exp-endpoint');
  const sourceInput = $('#exp-source');
  const apiKeyInput = $('#exp-apikey');
  const apiKeyHint = $('#exp-apikey-hint');
  const apiKeyToggle = $('#exp-apikey-toggle');
  const deleteBtn = $('#exp-delete-btn');

  idInput.value = isEdit ? exporter.id : suggestNextExporterId();
  idInput.readOnly = isEdit;
  endpointInput.value = isEdit ? exporter.endpoint : '';
  sourceInput.value = isEdit && exporter.source !== '—' ? exporter.source : 'HotRod';

  apiKeyInput.value = '';
  apiKeyInput.type = 'password';
  if (apiKeyToggle) apiKeyToggle.textContent = 'Show';

  if (isEdit && exporter.configured) {
    const previewLabel = exporter.tenant_id
      ? `${exporter.tenant_id} · ${exporter.key_preview}`
      : exporter.key_preview;
    apiKeyInput.placeholder = `Keep existing (${previewLabel}) or paste new key`;
    apiKeyHint.innerHTML = 'Leave blank to keep the existing API key, or paste a new key to replace it.';
  } else {
    apiKeyInput.placeholder = 'tenant_id::access_key::secret_key';
    apiKeyHint.innerHTML = 'Format: <code>&lt;tenant_id&gt;::&lt;access_key&gt;::&lt;secret&gt;</code>';
  }

  const activeSigs = isEdit ? (exporter.signals || []) : ['traces', 'metrics', 'logs'];
  $('#exp-sig-traces').checked = activeSigs.includes('traces');
  $('#exp-sig-metrics').checked = activeSigs.includes('metrics');
  $('#exp-sig-logs').checked = activeSigs.includes('logs');

  if (deleteBtn) deleteBtn.hidden = !isEdit;
  drawer.hidden = false;
  (isEdit ? endpointInput : idInput).focus();
}

function closeExporterDrawer() {
  editingExporterId = null;
  const drawer = $('#exporter-drawer');
  if (drawer) drawer.hidden = true;
}

async function handleSaveExporterForm(ev) {
  ev.preventDefault();
  const id = $('#exp-id').value.trim();
  const endpoint = $('#exp-endpoint').value.trim();
  const source = $('#exp-source').value.trim() || 'HotRod';
  const apiKey = $('#exp-apikey').value.trim();
  const signals = [];
  if ($('#exp-sig-traces').checked) signals.push('traces');
  if ($('#exp-sig-metrics').checked) signals.push('metrics');
  if ($('#exp-sig-logs').checked) signals.push('logs');

  const saveBtn = $('#exp-save-btn');
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
  }

  try {
    const res = await postJson('/api/exporters/save', {
      id,
      endpoint,
      source,
      apiKey,
      signals,
    });
    if (res.error) {
      showToast(res.error, 'error');
      return;
    }
    exportersList = res.exporters || exportersList;
    const savedId = res.exporterId || id;
    const wasEdit = Boolean(editingExporterId);
    closeExporterDrawer();
    renderExporters();
    const reloadSuffix = res.reload?.reloaded ? ' · collector hot-reloaded' : '';
    showToast(
      `${wasEdit ? 'Updated' : 'Added'} exporter ${savedId}${reloadSuffix}`,
      'success'
    );
    runExporterProbe({ id: savedId, silent: true });
  } catch (err) {
    showToast(`Failed to save exporter: ${err.message}`, 'error');
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save & Reload Collector';
    }
  }
}

async function handleDeleteExporter() {
  if (!editingExporterId) return;
  const targetId = editingExporterId;
  try {
    const res = await postJson('/api/exporters/delete', { id: targetId });
    if (res.error) {
      showToast(res.error, 'error');
      return;
    }
    exportersList = res.exporters || exportersList;
    delete exporterProbes[targetId];
    closeExporterDrawer();
    renderExporters();
    const reloadSuffix = res.reload?.reloaded ? ' · collector hot-reloaded' : '';
    showToast(`Removed exporter ${targetId}${reloadSuffix}`, 'info');
  } catch (err) {
    showToast(`Failed to delete ${targetId}: ${err.message}`, 'error');
  }
}

function renderExporters() {
  const container = $('#exporters-content');
  const countBadge = $('#exporters-count');
  if (!container) return;

  const activeCount = exportersList.filter((e) => e.enabled).length;
  if (countBadge) {
    countBadge.textContent = `${activeCount} / ${exportersList.length} active`;
  }

  container.innerHTML = '';
  if (exportersList.length === 0) {
    const card = document.createElement('div');
    card.className = 'empty-bucket-card';
    card.innerHTML = '<p class="empty-text">No Helix exporters found in collector configuration.</p>';
    container.appendChild(card);
    return;
  }

  const table = document.createElement('table');
  table.className = 'scenarios-table exporters-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th>Exporter</th>
        <th>Sending</th>
        <th>Endpoint</th>
        <th>Tenant ID</th>
        <th>X-Source</th>
        <th>Signals</th>
        <th>Connection</th>
        <th>Actions</th>
      </tr>
    </thead>
    <tbody class="exporter-rows"></tbody>
  `;
  const tbody = table.querySelector('.exporter-rows');

  for (const exp of exportersList) {
    const tr = document.createElement('tr');
    tr.dataset.exporterId = exp.id;
    if (exp.enabled) tr.classList.add('active');
    else tr.classList.add('exporter-disabled');

    const signalsHtml = ['traces', 'metrics', 'logs']
      .map((sig) => {
        const isOn = exp.signals?.includes(sig);
        return `<button type="button" class="signal-pill ${isOn ? 'signal-on' : 'signal-off'}" data-signal="${escape(sig)}" title="Click to toggle ${escape(sig)} pipeline for ${escape(exp.name)}">${escape(sig)}</button>`;
      })
      .join('');

    const tenantHtml = exp.tenant_id
      ? `<span class="tenant-badge" title="Key preview: ${escape(exp.key_preview)}">${escape(exp.tenant_id)}</span>`
      : `<span class="tenant-badge tenant-unconfigured">unconfigured</span>`;

    tr.innerHTML = `
      <td class="cell-exporter-name">
        <div class="exporter-id">${escape(exp.id)}</div>
      </td>
      <td class="cell-active"><div class="cell-active-container"></div></td>
      <td class="cell-endpoint">
        <a href="${escape(exp.endpoint)}" target="_blank" rel="noopener" class="endpoint-link" data-stop>${escape(exp.endpoint)}</a>
      </td>
      <td class="cell-tenant">${tenantHtml}</td>
      <td class="cell-source"><span class="source-badge">${escape(exp.source)}</span></td>
      <td class="cell-signals"><div class="signals-list">${signalsHtml}</div></td>
      <td class="cell-probe">${renderExporterProbeCell(exp)}</td>
      <td class="cell-actions">
        <button type="button" class="probe-one-btn edit-exporter-btn" title="Edit ${escape(exp.id)} configuration">Edit</button>
      </td>
    `;

    const cellActive = tr.querySelector('.cell-active .cell-active-container');
    const toggle = document.createElement('button');
    toggle.className = 'toggle' + (exp.enabled ? ' on' : '');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(!!exp.enabled));
    toggle.title = exp.enabled
      ? `Stop exporting all signals to ${exp.host}`
      : `Enable exporting all signals to ${exp.host}`;
    toggle.addEventListener('click', (ev) => {
      ev.stopPropagation();
      handleToggleExporter(exp);
    });
    cellActive.appendChild(toggle);

    // Per-signal pill toggles
    tr.querySelectorAll('.signal-pill').forEach((pill) => {
      pill.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const sig = pill.dataset.signal;
        const cur = new Set(exp.signals || []);
        if (cur.has(sig)) cur.delete(sig);
        else cur.add(sig);
        const ordered = ['traces', 'metrics', 'logs'].filter((s) => cur.has(s));
        handleToggleExporter(exp, ordered);
      });
    });

    const probeBtn = tr.querySelector('.test-exporter-btn');
    if (probeBtn) {
      probeBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        runExporterProbe({ id: exp.id });
      });
    }

    const editBtn = tr.querySelector('.edit-exporter-btn');
    if (editBtn) {
      editBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openExporterDrawer(exp);
      });
    }

    tr.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-stop]')) return;
      if (ev.target.closest('button')) return;
      openExporterDrawer(exp);
    });

    tbody.appendChild(tr);
  }

  container.appendChild(table);
}

function renderExporterProbeCell(exp) {
  const probe = exporterProbes[exp.id];
  let badge = '<span class="probe-badge probe-unknown">Not tested</span>';
  if (probe?.checking) {
    badge = '<span class="probe-badge probe-checking">Checking…</span>';
  } else if (probe) {
    if (probe.ok) {
      badge = `<span class="probe-badge probe-ok" title="Authenticated OTLP probe succeeded (HTTP ${probe.status})"><span class="status-dot"></span>${probe.status} OK · ${probe.latency_ms}ms</span>`;
    } else {
      const label = probe.error || (probe.status ? `HTTP ${probe.status}` : 'Error');
      badge = `<span class="probe-badge probe-fail" title="OTLP probe failed">${escape(label)}</span>`;
    }
  }
  return `
    <div class="probe-cell-wrap">
      ${badge}
      <button type="button" class="probe-one-btn test-exporter-btn" title="Test ${escape(exp.id)} endpoint">Test</button>
    </div>
  `;
}

bootstrap();

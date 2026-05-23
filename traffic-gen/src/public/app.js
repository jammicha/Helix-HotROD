// public/app.js
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let state = { scenarios: {}, in_flight: 0, max_in_flight: 100, history: [] };
let catalog = [];   // [{ id, name, description, mode, defaults }]
let openDrawerFor = null;

async function bootstrap() {
  catalog = await fetch('/api/scenarios').then((r) => r.json());
  renderTable();
  subscribeSSE();
  wireGlobalControls();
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
  });
  $('#drawer-close').addEventListener('click', closeDrawer);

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
}

function renderHeader() {
  const el = $('#in-flight');
  el.textContent = `${state.in_flight} / ${state.max_in_flight} in flight`;
  el.classList.toggle('warn', state.in_flight >= state.max_in_flight * 0.8 && state.in_flight < state.max_in_flight);
  el.classList.toggle('cap', state.in_flight >= state.max_in_flight);
}

function renderTable() {
  // sort: active scenarios first (preserving catalog order within each group)
  const sorted = [...catalog].sort((a, b) => {
    const aActive = state.scenarios?.[a.id]?.active ? 0 : 1;
    const bActive = state.scenarios?.[b.id]?.active ? 0 : 1;
    return aActive - bActive;
  });
  const tbody = $('#scenario-rows');
  tbody.innerHTML = '';
  for (const s of sorted) tbody.appendChild(renderRow(s));
  renderHeader();
}

function renderRow(s) {
  const st = state.scenarios?.[s.id] || { active: false, mode: s.mode };
  const tr = document.createElement('tr');
  tr.dataset.id = s.id;
  if (st.active) tr.classList.add('active');
  tr.innerHTML = `
    <td class="cell-name">
      <div class="scenario-name"><a href="${jaegerUrl(s.id)}" target="_blank" rel="noopener" data-stop>${escape(s.name)}</a></div>
      <div class="scenario-desc">${escape(s.description)}</div>
    </td>
    <td class="cell-active"></td>
    <td class="cell-mode">${escape(s.mode)}</td>
    <td class="cell-knobs">${renderKnobsSummary(s)}</td>
    <td class="cell-runid advanced-only">${renderRunId(s.id, st)}</td>
    <td class="cell-activity">${renderActivity(st)}</td>
    <td class="cell-last">${renderLast(s.id)}</td>
    <td class="cell-last-error advanced-only ${st.last_error ? 'has-error' : 'no-error'}">${escape(st.last_error || '—')}</td>
  `;
  // active cell
  const cellActive = tr.querySelector('.cell-active');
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

function renderActivity(st) {
  if (!st.active) return '<span class="dim">—</span>';
  const elapsed = formatElapsed(st.started_at);
  const parts = [];
  if (elapsed) parts.push(`<span class="activity-elapsed">${elapsed}</span>`);
  parts.push(`${st.sent || 0} sent`);
  parts.push(`${st.errors || 0} errors`);
  return `<span>${parts.join(' · ')}</span>`;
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
  let str;
  if (s.mode === 'burst') {
    str = `${knobs.count} × c${knobs.concurrency}`;
  } else if (s.mode === 'sustained') {
    const dur = knobs.duration === 'forever' ? '∞' : formatDuration(knobs.duration);
    // The rps knob is now interpreted as the CEILING — actual rate fluctuates
    // below it. The leading ≤ keeps that semantic visible in the table.
    str = `≤${knobs.rps} rps · ${dur}`;
  } else if (s.mode === 'ramp') {
    str = `${knobs.baseRps}→${knobs.maxRps} rps / ${knobs.rampDuration}s`;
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
  const result = await postJson(`/api/scenarios/${id}/run`, knobs);
  if (result.status === 'cap_exceeded') showToast(result.reason || 'in-flight cap reached');
}

async function startSustained(id) {
  const s = catalog.find((c) => c.id === id);
  const knobs = getSavedKnobs(s);
  await postJson(`/api/scenarios/${id}/run`, knobs);
}

async function stopScenario(id) {
  await fetch(`/api/scenarios/${id}/stop`, { method: 'POST' });
}

async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  return res.json();
}

function showToast(msg) {
  const el = $('#banner');
  el.textContent = msg;
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 4000);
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

function jaegerUrl(scenarioId) {
  const tags = encodeURIComponent(JSON.stringify({ 'scenario.id': scenarioId }));
  return `http://localhost:16686/search?service=traffic-generator&tags=${tags}&lookback=1h`;
}

// Drawer
function openDrawer(s) {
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
  for (const [k, v] of Object.entries(fields)) {
    const label = document.createElement('label');
    const isOverride = String(v) !== String(defaults[k]);
    const isDuration = k === 'duration';
    const displayValue = isDuration ? formatDuration(v) : String(v);
    const placeholder = isDuration ? 'forever, 30s, 5m, 1h' : '';
    label.innerHTML = `
      <span>${escape(k)}${isOverride ? ' <span class="knob-modified" title="customized">●</span>' : ''}</span>
      <input name="${escape(k)}" value="${escape(displayValue)}" placeholder="${escape(placeholder)}" autocomplete="off">
    `;
    form.appendChild(label);
    const input = label.querySelector('input');
    if (isDuration) {
      // Small hint row underneath
      const hint = document.createElement('span');
      hint.className = 'knob-hint';
      hint.textContent = '"forever" or a value like 30s / 5m / 1h';
      label.appendChild(hint);
    }
    // Auto-save on change AND on blur
    const save = () => {
      const raw = input.value;
      let parsed;
      if (isDuration) {
        parsed = parseDuration(raw);
        if (parsed === null) {
          // Invalid — flash red, restore prior value
          flashInvalidIndicator(input);
          input.value = formatDuration(getSavedKnobs(s)[k]);
          return;
        }
      } else {
        const num = Number(raw);
        parsed = (raw === '' || isNaN(num)) ? raw : num;
      }
      saveKnob(s.id, k, parsed);
      if (isDuration) input.value = formatDuration(parsed); // normalize display
      flashSavedIndicator(input);
      // Re-render the modified dot in the drawer
      const marker = label.querySelector('.knob-modified');
      const nowOverride = String(parsed) !== String(defaults[k]);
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
    });
    form.appendChild(reset);
  }
}

function defaultKnobsFor(s) {
  if (s.mode === 'burst') return { count: s.defaults.burst?.count ?? 10, concurrency: s.defaults.burst?.concurrency ?? 5 };
  if (s.mode === 'sustained') return { rps: s.defaults.sustained?.rps ?? 1, duration: s.defaults.sustained?.duration ?? 'forever' };
  if (s.mode === 'ramp') return { baseRps: s.defaults.ramp?.baseRps ?? 1, maxRps: s.defaults.ramp?.maxRps ?? 50, rampDuration: s.defaults.ramp?.rampDuration ?? 60 };
  return {};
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
    li.innerHTML = `<span>${it.run_id.slice(-8)}</span><a href="${it.jaeger_url || jaegerUrl(s.id)}" target="_blank" rel="noopener">Jaeger →</a>`;
    ul.appendChild(li);
  }
}

bootstrap();

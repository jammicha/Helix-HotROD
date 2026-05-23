# Hotrod Traffic Generator — Design Spec

**Status:** Draft, awaiting user approval
**Date:** 2026-05-22
**Author:** Brainstorming session in `jaeger-hotrod`

---

## 1. Context

The `jaeger-hotrod` docker-compose stack runs hotrod + a collector + Jaeger as a
local OpenTelemetry demo environment. Driving traffic into hotrod today means
typing `curl http://localhost:8085/dispatch?customer=123` by hand, which is fine
for one-offs but useless for:

- Demonstrating OTel observability stories (errors, latency, contention,
  cascading failure) to live audiences.
- Generating ambient traffic to talk over during a demo.
- Producing the trace shapes you actually want to look at in Jaeger without
  hand-scripting bursts in a terminal.

The generator is a new container in the same docker-compose project: a small
Node service with a UI that fires curated traffic patterns into hotrod and
emits its own OTel spans so each run is end-to-end traceable.

## 2. Goals & non-goals

### Goals

- **Demo-grade polish** with knobs available when needed — the audience is
  both "me exploring OTel" and "live customer demos."
- **Per-scenario burst or sustained** modes where appropriate.
- **End-to-end traces** — generator emits its own root span per scenario run,
  propagates `traceparent` to hotrod, so one Jaeger trace tells the full story.
- **Zero upstream hotrod changes.** The generator works purely against
  hotrod's existing HTTP surface.
- **Safe by default** — hard cap on in-flight requests so it can't accidentally
  hang the user's laptop during a live demo.

### Non-goals (v1)

- Auth, persistence, custom-scenario authoring via UI, run history beyond an
  in-memory ring buffer, CSV export, Prometheus metrics on the generator itself,
  multi-user collaboration.

## 3. Architecture

New service in `docker-compose.yml` alongside `jaeger`, `otel-collector`,
`hotrod`. Same `jaeger-example` network.

```
                    docker-compose project: jaeger-hotrod
   ┌──────────────────────────────────────────────────────────────┐
   │  Browser  ───► traffic-gen ───► hotrod ───► otel-collector   │
   │  (:8086)   POST  (Node 20)  HTTP   :8080      :4318          │
   │            SSE              + traceparent       │            │
   │                                                 ├─► jaeger   │
   │                                                 └─► helix-   │
   │                                                     gateway  │
   │                                                              │
   │  traffic-gen also exports its own spans ──► otel-collector   │
   └──────────────────────────────────────────────────────────────┘
```

### Container specifics

| Property | Value |
|---|---|
| Service name | `traffic-gen` |
| Image | Built from `./traffic-gen/Dockerfile` (Node 20-alpine) |
| Host port | `8086` (8085/8088 are hotrod, per the project port map) |
| Container port | `8080` |
| Network | `jaeger-example` |
| `depends_on` | `hotrod`, `otel-collector` |
| Env | `HOTROD_URL=http://hotrod:8080`, `OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318`, `OTEL_SERVICE_NAME=traffic-generator`, `MAX_IN_FLIGHT=100` |
| Dev bind mount | `./traffic-gen/src` mounted into `/app/src` for hot-edit |

### Tech stack

- Node 20 + Express
- OTel via `@opentelemetry/sdk-node` + `@opentelemetry/instrumentation-http`
  (auto-instruments outbound `fetch`, propagates `traceparent` for free)
- `p-limit` for per-scenario concurrency caps
- Frontend: a single `index.html` served by Express, vanilla JS, Pico.css via
  CDN (no build step)
- SSE for live UI updates (no polling)

## 4. Scenario catalog

All seven scenarios are grounded in hotrod's existing behavior — no upstream
changes required.

| ID | Mode | Customer ID strategy | Demonstrates |
|---|---|---|---|
| `baseline` | sustained | random from `[123, 567, 392, 731]` | Steady valid traffic — hotrod's natural ~300ms MySQL baseline and 1-in-5 Redis flake surface naturally |
| `error_storm` | sustained | random from `[999, 998, 997, 0, -1]` (all invalid) | Error spans, log correlation, 500 propagation |
| `flaky_downstream` | sustained | valid IDs | Hotrod's built-in 1-in-5 Redis `GetDriver` timeout, surfaced via sustained load |
| `black_friday` | burst | **same** valid ID across all calls | MySQL mutex queueing on the customer service — the canonical hotrod baggage-propagation demo |
| `route_saturation` | burst | **varied** valid IDs | Saturates the frontend route worker pool (size 3 by default) — late route calls queue, visible in span timing |
| `mixed_load` | sustained | per-tick weighted pick: 85% `baseline`, 10% `error_storm`, 5% `route_saturation` | Ambient demo traffic — "what production looks like" |
| `cascading_failure` | ramp | varied valid IDs, concurrency ramps `1 → 50` over `rampDuration` (default 60s) | p99 explosion in real time |

### Why `route_saturation` doesn't need a hotrod patch

The hotrod frontend uses a fixed-size worker pool (3) to fan out parallel
route calls per dispatch. With ~10 route calls per dispatch and 30 concurrent
dispatches in flight, you saturate the pool naturally — late calls queue.
This is visible in span timing without any code changes.

## 5. Scenario engine

```ts
type Scenario = {
  id: ScenarioId,
  name: string,
  description: string,
  mode: 'burst' | 'sustained' | 'ramp',
  defaults: {
    burst?:     { count: number, concurrency: number },
    sustained?: { rps: number, duration: number | 'forever' },
    ramp?:      { baseRps: number, maxRps: number, rampDuration: number },
  },
  nextCall: (iteration: number) => { customerId: number },
}
```

A single `runner` drives all scenarios. Responsibilities:

1. **Fire requests** to `${HOTROD_URL}/dispatch?customer=${id}`. OTel
   auto-instrumentation sets `traceparent` on the outbound `fetch`. The
   iteration's span is the active context, so hotrod's frontend span attaches
   under it.

2. **Enforce the safety cap.** Global `inFlight` counter (a plain number;
   single-threaded Node guarantees no races).
   - **Burst:** refuse to start the scenario if `inFlight + count > MAX_IN_FLIGHT`.
     UI shows a one-time toast.
   - **Sustained / ramp:** skip the tick if firing would exceed the cap. Emit
     a `request.refused_safety_cap` event on a thin parent span so the skip
     is visible in Jaeger, not just in logs.

3. **Track running scenarios.** Each active scenario has an
   `AbortController`. Stop endpoints abort it.
   - Burst scenarios run to completion (no stop control).
   - Sustained / ramp scenarios are cancellable.

### Concurrency

- **Burst:** `Promise.all` wrapped in `p-limit(concurrency)` to honor
  per-scenario concurrency (defaults: `black_friday: 10`, `route_saturation: 30`,
  `baseline: 1`).
- **Sustained:** `setInterval(fire, 1000/rps)`. Each tick calls `fire()` with
  `void` (no await); counter increments on send, decrements on response/error.
- **Ramp (`cascading_failure`):** sustained with `rps` recomputed each tick as
  `min(maxRps, baseRps + (elapsed/rampDuration) * (maxRps - baseRps))`.

## 6. OTel emission shape

```
scenario.black_friday              ← root span (kind=INTERNAL)
├─ scenario.iteration              ← one per HTTP call (kind=INTERNAL)
│  └─ HTTP GET                     ← auto-instrumented client span (kind=CLIENT)
│     └─ HTTP GET /dispatch        ← hotrod frontend (kind=SERVER) via traceparent
│        ├─ HTTP GET /customer
│        ├─ /driver.DriverService/FindNearest
│        └─ HTTP GET /route × 3
├─ scenario.iteration
│  └─ ...
└─ scenario.iteration
   └─ ...
```

### Resource attributes (every span)

- `service.name = traffic-generator`
- `service.version` from `package.json`
- `deployment.environment = local`

### Root span attributes (`scenario.<id>`)

- `scenario.id`
- `scenario.mode`
- `scenario.run_id` — short ULID, also returned to UI
- `scenario.params.*` — flattened user-supplied knobs

### Iteration span attributes (`scenario.iteration`)

- `scenario.iteration` — 0-indexed
- `scenario.target_customer_id`
- `http.response.status_code` (also set by auto-instrumentation, repeated here
  for ergonomic filtering in Jaeger UI)

### Span events

- `request.refused_safety_cap` on the iteration span when a tick is skipped
- `scenario.completed` / `scenario.stopped` on the root span at end

### Sustained-scenario root-span cap

To avoid one 30-minute trace, sustained roots close at **5 minutes** of
wall-clock. If the scenario is still running, a new root opens with a freshly
minted `scenario.run_id` (still a ULID — not a counter). UI shows the active
`run_id` and the count of prior `run_id`s that belong to the same logical
sustained session.

### Searchability

- `service.name="traffic-generator"` → every run
- `scenario.id="black_friday"` → all runs of one scenario
- The UI's per-scenario "Jaeger →" link templates these filters into the
  Jaeger UI URL.

## 7. UI design

Single page served at `http://localhost:8086`. Table layout (GrowthBook-style),
no icons.

### Header

- Title: "Hotrod Traffic Generator"
- Live in-flight counter: `N / 100 in flight` (turns yellow at 80%, red at 100%)
- "Jaeger →" link
- "Stop all" button (always visible)

### Table columns

| Column | Content |
|---|---|
| **Scenario** | Name (links to Jaeger filtered to that scenario) + one-line description in muted text |
| **Active** | For sustained/ramp: toggle (ON = running, with pulsing red dot beside it). For burst: a "Fire" button — during the brief burst window the button is disabled and the Activity column populates with live counters. |
| **Mode** | `burst` / `sustained` / `ramp` |
| **Activity** | When active: `{rps} rps · {sent} sent · {in_flight} in flight`. When idle: `—`. |
| **Last run** | Relative time of last run, or `—` if never |

### Interactions

- **Row click** opens a slide-out detail drawer:
  - Knobs form for that scenario (count, concurrency, rps, duration,
    customer_id — defaults pre-filled)
  - Last 5 runs of that scenario, each linking to Jaeger
- **Auto-sort:** running scenarios float to the top of the table.
- **Live updates** via SSE — no polling. Counters tick in real time.
- **Cap reached:** burst scenarios show a toast on Fire; the affected row's
  Fire button briefly shows "Cap reached" inline.

### What's out of v1

- Number-key keyboard shortcuts (deferred — captured in §10)
- Auto-hide "Stop all" (deferred — captured in §10)

## 8. API surface

Express, JSON. No auth (local-only tool).

| Method & path | Purpose | Body / params | Returns |
|---|---|---|---|
| `GET /api/scenarios` | List catalog with defaults | — | `[{ id, name, description, mode, defaults }]` |
| `POST /api/scenarios/:id/run` | Start sustained/ramp or fire burst | optional knobs: `{ count?, concurrency?, rps?, duration?, customer_id?, ramp_duration? }` | `{ run_id, status: 'started' \| 'completed' \| 'cap_exceeded', jaeger_url }` |
| `POST /api/scenarios/:id/stop` | Stop a running sustained/ramp | — | `{ status: 'stopped' \| 'not_running' }` |
| `POST /api/stop-all` | Cancel everything | — | `{ stopped: number }` |
| `GET /api/status` (SSE) | Live state stream | — | `event: status` frames (see below) |

### SSE `status` frame shape

```json
{
  "in_flight": 7,
  "scenarios": {
    "error_storm": {
      "active": true,
      "mode": "sustained",
      "activity": { "rps": 5, "sent": 43, "in_flight": 7 },
      "last_run_id": "01HXX..",
      "last_run_at": "2026-05-22T20:01:33Z"
    },
    "baseline": { "active": false, "mode": "sustained", "last_run_at": "..." }
  },
  "history": [
    { "run_id": "01HXX..", "scenario_id": "error_storm", "started_at": "...", "ended_at": null, "jaeger_url": "http://localhost:16686/..." }
  ]
}
```

### Coalescing

Frames are coalesced to ≥100ms intervals so a burst of 30 doesn't fire 30 SSE
frames. The UI sees smooth ticking instead of a flood.

### History

Last 20 runs in-memory, oldest evicted. Feeds the per-scenario detail
drawer (filtered to that scenario's last 5).

## 9. Error handling & edge cases

| Condition | Behavior |
|---|---|
| Hotrod unreachable (3 consecutive `ECONNREFUSED`/`ETIMEDOUT`) | Sustained scenarios self-stop. SSE frame includes `error: "hotrod_unreachable"`. UI shows banner; banner clears automatically when the next request succeeds. |
| Hotrod unreachable during a burst | Individual iterations fail (recorded as error spans). Burst still "completes" so failure is visible. |
| Collector unreachable | OTel SDK buffers up to ~2048 spans, then drops silently. Not surfaced in UI (noise). |
| Safety cap reached — burst | Refuse to start. Toast: `"Can't fire 30 — would exceed in-flight cap of 100 (currently 78)"`. |
| Safety cap reached — sustained/ramp | Skip the tick. Emit `request.refused_safety_cap` event on a thin parent span. |
| Container restart while scenarios running | All state lost. New container starts idle. No persistence. |
| Race conditions on shared state | Single Node process, single event loop — no concurrent mutation. `inFlight` is a plain number. |

## 10. Testing strategy

1. **Vitest unit tests** for the scenario engine. Pure logic with injected
   dependencies (mock `fetch`, fake timers). Cover: cap enforcement, sustained
   tick scheduling, ramp rps math, burst concurrency, AbortController stop.
2. **Vitest integration test** against a mock hotrod (`http.createServer`
   stub on a random port). Verifies per-scenario request shape — URL,
   query params, parallelism pattern, header propagation. ~5 tests, one file.
3. **No browser tests.** UI is small enough for visual review during dev.
4. **Smoke test** in docker-compose: `curl http://localhost:8086/api/scenarios`
   after `docker compose up` as a basic liveness probe. Could be a
   `make smoke` target later if needed.

## 11. Deliberately out of scope (so they don't get re-proposed)

- Authentication / authorization
- Persistence (run history, configs)
- Run history beyond 20 in-memory entries
- Custom scenario authoring via UI
- CSV / JSON export of runs
- Prometheus metrics on the generator (OTel is enough)
- Multi-user collaboration / shared state across browsers
- Number-key keyboard shortcuts (1-7)
- Auto-hide "Stop all" when nothing is running
- Browser-based E2E tests

## 12. Open file layout (preview for implementation plan)

```
jaeger-hotrod/
├── docker-compose.yml          ← add traffic-gen service
├── traffic-gen/
│   ├── Dockerfile
│   ├── package.json
│   ├── src/
│   │   ├── index.js            ← Express bootstrap, OTel init
│   │   ├── scenarios.js        ← catalog (the table in §4)
│   │   ├── runner.js           ← engine (§5)
│   │   ├── otel.js             ← span helpers, run_id minting
│   │   ├── sse.js              ← coalesced status broadcaster
│   │   └── public/
│   │       ├── index.html
│   │       ├── app.js
│   │       └── style.css       ← thin overlay on Pico.css
│   └── test/
│       ├── runner.test.js
│       └── scenarios.test.js
```

Final structure may shift during implementation, but this is the target.

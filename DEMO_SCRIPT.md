# HotROD on Helix — OpenTelemetry + AIOps Demo Script

A presenter-ready narrative for showing how OpenTelemetry traces in **BMC Helix AIOps**
turn a vague *"the app feels slow / users are complaining"* into a precise root cause —
and how Helix escalates anomalies into **Situations** with automatic RCA.

---

## The premise (say this first — ~30s)

> "Meet **HotROD — Rides On Demand**, a ride-hailing dispatch platform. A customer requests a
> ride, the system looks up their account, finds nearby drivers, calculates each driver's ETA,
> and dispatches the closest one. Every step is instrumented with **OpenTelemetry**, and the
> traces flow straight into **Helix**. When something goes wrong, your customers feel it before
> your dashboards do. Let's watch OTel find the problem for us."

The app is deliberately a *distributed* system (frontend → customer service → driver service →
route service → caches/DB), so a single ride request fans out into a multi-service trace — exactly
where logs and metrics alone leave you guessing and **traces shine**.

---

## Your two screens

| Screen | URL | Role |
|---|---|---|
| **Traffic Generator** | http://localhost:8086 | Your control room — click a scenario card to inject a realistic traffic pattern; live throughput/error counters per scenario. |
| **View OTel Data** | http://localhost:8765 → *View OTel Data* | The Helix OTel viewer — where the story is told. |

**Viewer tabs you'll use:**
- **Overview** — service map, summary stats + heatmap, and the **Insights** panel (a Davis-style
  anomaly narrator that auto-calls out error/latency spikes). Your "at a glance, is it healthy?"
- **Traces** — the searchable waterfall list. Click a trace → span-by-span timeline (the money shot).
- **Operations** — per-operation latency/throughput/error %, with search + latency-trend sparklines.
  Your "*which* operation is the problem?"
- **Logs & Errors** — correlated logs and the exception/error feed.

> **Tip:** every trace's entry span carries a **`demo.finding`** attribute — a one-line "what this
> trace reveals." Type a keyword into the Traces search box to land on the punchline instantly.

---

## The arc — run them in this order

A deliberate escalation. Each scenario teaches a *different* observability lesson, and together they
build the case that traces (not just logs/metrics) are what reveal modern app issues.

| # | Click this card | The lesson | Symptom class |
|---|---|---|---|
| 1 | **Normal Operations** | What "healthy" looks like | (baseline) |
| 2 | **Unregistered Rider Surge** | Hard failures — *which* op is 500-ing | Errors |
| 3 | **Flaky Driver-Location Service** | The **hidden** problem dashboards miss | Handled errors |
| 4 | **Corporate Fleet Surge** | Slow ≠ network — it's **lock contention** | Latency |
| 5 | **Rush-Hour Routing Overload** | Same symptom, different cause — **saturation** | Latency |
| 6 | **Flash-Sale Meltdown** | One outage, failures everywhere — **cascade** | Cascading failure |
| 7 | **Production Traffic** | The realistic blend; leave it running | Mixed (85/10/5) |
| → | *(Send to AIOps)* | Trace viewer → **Situation + RCA** | The payoff |

Let each scenario run ~30–60s before you narrate, so the viewer has data to show.

---

## Scenario-by-scenario

### 1. Normal Operations — *establish the baseline*
- **Run:** click **Normal Operations** (steady, fully healthy traffic).
- **Show:** Overview → green service map, flat error rate. Then Traces → open one → a clean,
  fast waterfall: `Request Ride → Lookup Customer Profile → Find Nearest Drivers → Calculate Trip ETA`.
- **Say:** *"This is our control. Sub-second, no errors, every service green. Remember this shape —
  every problem we cause next will distort it in a way the trace makes obvious."*
- **`demo.finding`:** *Healthy baseline — clean, fast trace with no anomalies.*

### 2. Unregistered Rider Surge — *hard errors, pinpointed*
- **Symptom:** a wave of ride requests for closed/unknown accounts.
- **Run:** click **Unregistered Rider Surge**.
- **Show:** Overview → Insights flags the error spike. **Operations** tab → `Lookup Customer Profile`
  jumps to a high error %. Open a failing trace → the error is stamped on the exact span
  (`Fetch Customer Record`, status ERROR).
- **Say:** *"Metrics tell me error rate is up. OTel tells me **which operation** and **why** — the
  customer lookup is rejecting unknown accounts. No log-grepping across five services."*
- **`demo.finding`:** *Failed customer lookups (500) — invalid/unknown accounts; drill into the failing operation.*

### 3. Flaky Driver-Location Service — *the problem your dashboards hide* ⭐
- **Symptom:** the driver-location cache times out ~1-in-5 and retries — **requests still succeed.**
- **Run:** click **Flaky Driver-Location Service**.
- **Show:** Overview → success rate looks **fine** (this is the trap). Now open a trace → you can
  **see the retry**: a failed cache call, then a successful one, padding the latency. The trace is
  "successful" but carries a handled error inside.
- **Say:** *"Here's what makes traces special. Your uptime dashboard is **green** — every request
  succeeded. But OTel shows the retry storm underneath that's quietly eating your latency budget.
  This is invisible to metrics and scattered across logs. The trace makes it one glance."*
- **`demo.finding`:** *Handled retries — the driver-location cache flakes but recovers, so the request still succeeds.*

### 4. Corporate Fleet Surge — *slow, because of a lock*
- **Symptom:** one corporate account books many rides at once; concurrent lookups serialize.
- **Run:** click **Corporate Fleet Surge** (a burst against a single pinned account).
- **Show:** open a trace → a distinct **`Acquire customer-table lock`** span sitting in the timeline
  as a growing wait bar; later requests wait longer. Latency is in the *wait*, not the work.
- **Say:** *"Same 'it's slow' complaint — but the trace shows the time isn't in the network or the
  query, it's **queuing for a lock**. Concurrent requests for the same customer record serialize.
  You'd never see this in an average-latency chart."*
- **`demo.finding`:** *Lock contention — concurrent lookups serialize on the customer record; see the 'Acquire customer-table lock' wait.*

### 5. Rush-Hour Routing Overload — *same symptom, totally different cause*
- **Symptom:** a demand spike floods the routing engine.
- **Run:** click **Rush-Hour Routing Overload**.
- **Show:** open a trace → repeated **`Queue for route worker`** wait spans before each route
  calculation. Customer lookups are fast here — the bottleneck moved downstream to a **worker pool
  of 3** that can't keep up with the per-driver route fan-out (queue waits ~0.4–0.6s).
- **Say:** *"Also 'slow' — but a completely different root cause. Last time it was a lock; this time
  it's a **saturated worker pool**. Two identical symptoms, two different fixes, and the trace is the
  only thing that tells them apart."*
- **`demo.finding`:** *Route worker-pool saturation — the per-driver route fan-out queues for a limited pool.*

### 6. Flash-Sale Meltdown — *the cascade*
- **Symptom:** a flash-sale ramp (1→50 rps) overwhelms the customer database until it fails.
- **Run:** click **Flash-Sale Meltdown** (a ramping load).
- **Show:** Overview → error rate goes vertical; Insights narrates the combined spike. Open a trace →
  **every span is red**, and the trace tree shows the failure **originating at `Fetch Customer Record`**
  (the DB) and **propagating up** through `Lookup Customer Profile → Request Ride`. It fails *fast* —
  a clean outage, not a slow hang.
- **Say:** *"One root cause — the customer database is down — but failures **everywhere**. The trace
  tree points straight at the origin and shows the blast radius. This is the moment to hand off to
  Helix AIOps, because in real life you'd have **hundreds** of these per minute."*
- **`demo.finding`:** *Cascading failure — a customer-database outage propagates up to the dispatch entry point.*

### 7. Production Traffic — *the realistic backdrop*
- **Run:** click **Production Traffic** and **leave it running** as ambient load.
- **Show:** Overview → a realistic blend: ~85% healthy, ~10% failed, ~5% slow. The error rate hovers
  around 10% — exactly the designed mix.
- **Say:** *"This is what real traffic looks like — mostly fine, with a tail of failures and slow
  requests hiding in the volume. The job of Helix is to surface the needles in that haystack
  automatically — which is the next thing I'll show you."*
- **`demo.finding`:** *Mixed production traffic — a realistic blend of healthy, failed, and slow requests.*

---

## The payoff — from trace viewer to **Helix AIOps Situation**

This is the "why AIOps, not just a trace viewer" close.

1. With **Flash-Sale Meltdown** (or any errored trace) on screen, open the trace's detail drawer and
   click **"Send to AIOps."**
2. Behind the scenes that posts an **enriched anomaly event** to the Helix Events API
   (`POST /api/situations/convert-trace` → events-service), classified as **`OTEL_TRACE_ANOMALY`**.
3. In **Helix AIOps**, the event correlates into a **Situation** that carries real RCA:
   - **Probable cause** — the offending service + operation (e.g. *customer-db / Fetch Customer Record*).
   - **Error type, message, and code location** — pulled from the span's exception data.
   - **Affected services / component count** — the blast radius.
   - A **deep-link back to this exact trace**, and it **auto-closes** when the condition recovers.

> **The line that lands it:** *"A trace viewer shows me **one** request. Helix AIOps takes the storm
> of anomalous traces, correlates them into **one Situation**, names the **root cause**, tells me the
> **business impact**, and links me back to the evidence — without a human triaging a thousand
> alerts. That's the difference between **observability data** and **AIOps**."*

> Prereq: the AIOps payoff needs a connected Helix tenant with the `OTEL_TRACE_ANOMALY` class +
> correlation policy provisioned (Settings → *Provision event class* / *Provision correlation policy*).
> The local viewer story (scenarios 1–7) works standalone with no tenant.

---

## Presenter notes

- **Pacing:** start each scenario, talk for ~30–60s while data accumulates, *then* open a trace.
- **Find the punchline fast:** Traces search box → type a keyword (e.g. `lock`, `retry`, `cascade`) to
  jump to the trace whose `demo.finding` matches.
- **Reset between takes:** **Stop All** in the Traffic Generator clears every running scenario.
- **Good ambient state:** leave **Production Traffic** running so the viewer always has live data.
- **One-sentence throughline:** *"Logs tell you what happened in one service; metrics tell you something
  is wrong; **traces tell you where and why across all of them — and Helix turns that into the answer.**"*

---

## CLI fallback (if you'd rather script it than click)

Control API on `http://localhost:8086`:

```bash
# Run a scenario  (ids: baseline · error_storm · flaky_downstream · black_friday
#                       · route_saturation · mixed_load · cascading_failure)
curl -s -X POST http://localhost:8086/api/scenarios/<id>/run

# Stop one / stop everything
curl -s -X POST http://localhost:8086/api/scenarios/<id>/stop
curl -s -X POST http://localhost:8086/api/stop-all

# Live status (SSE)
curl -s http://localhost:8086/api/status
```

| Card name (UI) | Scenario id (API) |
|---|---|
| Normal Operations | `baseline` |
| Unregistered Rider Surge | `error_storm` |
| Flaky Driver-Location Service | `flaky_downstream` |
| Corporate Fleet Surge | `black_friday` |
| Rush-Hour Routing Overload | `route_saturation` |
| Production Traffic | `mixed_load` |
| Flash-Sale Meltdown | `cascading_failure` |

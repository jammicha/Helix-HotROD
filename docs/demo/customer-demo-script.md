# Customer Demo Script — OTel Data Landing in Helix AIOps

**Purpose:** Walk a prospect or existing customer through how OpenTelemetry-instrumented apps surface in Helix AIOps. The traffic-gen + HotROD stack is the local demo source; Helix AIOps is the destination.

**Audience:** Technical buyers, SREs, platform engineers, application owners.

**Length:** ~20 minutes including Q&A. Core demo is 12 minutes.

**Demo storyline:**
> "Modern apps emit OTel data — traces, metrics, logs. Helix AIOps ingests all three signals and surfaces incidents before your users notice. Today I'll generate four realistic traffic patterns against a microservices app and show you what each looks like in AIOps."

---

## Pre-flight (do 15 min before the call)

### 1. Stack is healthy

```bash
cd /Users/jammicha/dev/jaeger-hotrod
docker compose ps                       # all containers should show Up
curl -sf http://localhost:8086/api/health > /dev/null && echo "traffic-gen OK"
curl -sf http://localhost:16686         > /dev/null && echo "jaeger OK"
# Helix gateway forwarding — toggle happy_path on briefly and watch the collector forward
curl -sS -X POST -H 'content-type: application/json' -d '{}' \
  http://localhost:8086/api/scenarios/happy_path/run > /dev/null
sleep 5
curl -sS -X POST http://localhost:8086/api/scenarios/happy_path/stop > /dev/null
docker logs jaeger-hotrod-otel-collector-1 --tail 5 | grep -i 'helix_sidecar' && echo "helix forward OK"
```

If anything's red, fix it BEFORE joining the call. `docker compose up -d --build` resolves most things; check `docker logs` per service if not.

### 2. Tabs to open

| Tab | URL | Purpose |
|---|---|---|
| 1 | http://localhost:8086 | Traffic generator UI (the "knob board") |
| 2 | http://localhost:16686 | Jaeger UI — show local trace store |
| 3 | Helix AIOps tenant URL | The destination — make sure you're logged in |
| 4 | (optional) Terminal tailing `docker logs -f jaeger-hotrod-otel-collector-1` | Proof-of-life for the OTel pipeline |

### 3. Pre-warm

Toggle `happy_path` on for ~30 seconds 5 minutes before the call, then off. Why: first request has cold-start latency (JIT, connection pools); subsequent runs look clean. Don't let your audience see a 3s baseline trace and think it's representative.

### 4. Helix AIOps preparation

- Confirm the events class for hotrod traces is provisioned in your tenant (if needed for dedupe/severity).
- Pre-position the AIOps Events list and a saved query that filters to `service.name=traffic-generator` if your tenant supports it.

---

## Opening (2 min)

**Slide / verbal context, NO clicks yet:**

> "What I'm going to show you isn't a slideware demo. It's a live pipeline: a real microservices app, real OTel instrumentation, real telemetry flowing through an OpenTelemetry collector and into Helix AIOps. The app is Jaeger's reference 'HotROD' ride-sharing demo — frontend, customer service, driver service, route service, MySQL, Redis. The traffic generator on the left fires controlled, realistic traffic patterns. Helix AIOps on the right shows you what an SRE would see in production."

**Why this framing works:** sets expectations that they'll see plumbing they could reproduce, not vendor magic.

---

## Act 1 — Healthy baseline (3 min)

**Goal:** establish what "normal" looks like so anomalies stand out later.

**Switch to Tab 1 (traffic-gen UI).**

> "This is a generator I built to simulate user traffic. Seven scenarios. Let's start with the most boring one — Happy Path. Clean requests, valid customers, no errors. This runs as a steady background load — flip it on and we'll have a constant trickle of healthy traffic to look at."

**Toggle `happy_path` ON.**

Row highlights, pulse dot appears, Activity ticks up at ~2 rps. Leave it running — this is your ambient baseline for the rest of the demo.

**Switch to Tab 2 (Jaeger UI).**

> "Each trace tells a complete story. Frontend received the request, called customer service, called driver, called route — about 16 spans across 4 services for a single ride dispatch. This is the OTel auto-instrumentation doing its work — no manual span code in the app, just the SDK."

**Click into one trace, expand the waterfall.**

Point out:
- "Notice each span carries `user.tier`, `geo.region`, `session.id`, `device.type` — those are synthetic attributes I generate per request, but in production they'd come from your app context."
- "And every span has a duration. Helix AIOps aggregates these into RED metrics — Rate, Errors, Duration — without you instrumenting metrics separately."

**Switch to Tab 3 (Helix AIOps).**

> "Same data, AIOps view. Notice the service map auto-populated — AIOps figured out the topology from the traces themselves. No configuration."

Pause for questions. Common one: *"Did you have to write any of that instrumentation?"* — Answer: the OTel SDK plus a few lines of init code in the generator. The HotROD app uses the standard Jaeger Go SDK. The collector handles routing.

---

## Act 2 — Errors and root-cause depth (4 min)

**Goal:** show how Helix AIOps surfaces errors AND lets you trace them back to the actual failing request.

**Back to Tab 1.**

> "Now let's break something. The `error_storm` scenario sends requests with invalid customer IDs — your app would see this as 'unknown user' errors. In production this might be a bad deploy, a corrupted cache, or just a buggy client."

**Click the toggle on `error_storm` to start it as a sustained run.**

Notice: row stays highlighted with the pulsing red dot, Activity shows `5 rps · N sent`.

**Wait 10-15 seconds. Switch to Tab 3 (Helix AIOps).**

> "Error rate just spiked. AIOps detected the anomaly within seconds. Without OTel, you'd be staring at a Datadog dashboard wondering which service to look at. With trace data feeding AIOps, you can drill straight from the alert to the failing request."

**Click into an Event / anomaly. Drill to a failed trace.**

> "Here's a single failed request. You can see the customer service returned 500 — and because OTel logs are correlated to the trace by `trace_id`, the log line that explains WHY is right here in the same view. Customer ID 999 not found. That's the kind of context that turns a 2 AM page into a 5-minute fix."

**Back to Tab 1, toggle `error_storm` OFF.**

Pause for questions. Common one: *"How does the log correlation work?"* — Answer: the OTel Logs SDK attaches the active span's `trace_id` and `span_id` to every log record. The collector forwards both signals to Helix AIOps which joins them on `trace_id`.

---

## Act 3 — Latency and contention (the "wow") (4 min)

**Goal:** show OTel revealing the WHY behind slowness — the killer feature for app teams.

**Back to Tab 1.**

> "Now the demo every observability vendor wishes they could do well. Black Friday — same customer, lots of concurrent requests. This simulates a checkout storm or a viral product page. The HotROD app has a single-connection MySQL mutex on the customer service — exactly the kind of contention bug you find in real apps. Watch what shows up."

**Click `Fire` on `black_friday`.**

10 concurrent requests fly, MySQL serializes them.

**Wait 5 seconds. Switch to Tab 3 (Helix AIOps).**

**Find the most recent black_friday trace. Open the waterfall.**

> "Look at this stair-step pattern. Each request waits for the previous one to release the MySQL lock. You can SEE the queueing. The frontend span is fast, the customer service span has this big gap before it actually does work — that's lock-acquisition time. Without distributed tracing, you'd see 'p99 is bad' and have no idea why. With tracing, you see the lock. With AIOps, the lock gets flagged as the bottleneck automatically."

**Bonus, if time:** click a single span, point at the `user.tier` attribute — say "Now imagine filtering Helix to 'gold-tier users with p99 > 2s' — that's a routine query, not a project."

Pause for questions. Common one: *"Do you need to add manual instrumentation for that?"* — Answer: the auto-instrumentation captures the spans; the contention shows up in span timing automatically. Zero app-code changes.

---

## Act 4 — Cascading failure (the closer) (3 min)

**Goal:** show real-time incident detection — what makes AIOps worth buying.

**Back to Tab 1.**

> "Last scenario — cascading failure. Concurrency ramps from 1 to 50 over 60 seconds. This is what a real incident looks like: gradually building load, then everything falls over. Watch AIOps in real time."

**Toggle `cascading_failure` ON. Immediately switch to Tab 3 (Helix AIOps).**

For the next 60 seconds, narrate live:
- "10 seconds in — p50 still normal, p99 starting to rise."
- "30 seconds in — error rate ticking up. Backend retries are piling on."
- "45 seconds in — AIOps should be flagging this as an anomaly..."
- "60 seconds in — there's the incident. AIOps caught the pattern before a human would have."

**Toggle `cascading_failure` OFF.**

> "In production you'd want that detection 30 seconds in, not 60. AIOps uses time-series anomaly detection on the metrics it derives from the traces — Rate, Errors, Duration. That's why instrumenting your apps with OTel pays off across the entire observability stack: one set of telemetry, multiple downstream uses."

---

## Closing (1-2 min)

> "What you just saw, top to bottom:
> 1. OTel-instrumented app emits traces, logs, derived metrics.
> 2. A standard OpenTelemetry collector routes everything — no vendor lock-in at the data layer.
> 3. Helix AIOps ingests all three signals and turns them into incidents you can action.
>
> Three takeaways:
> - **Your developers instrument once** with OTel — works across every observability vendor you'll ever use.
> - **The collector is the integration point** — fan out to AIOps, Splunk, Datadog, your data lake, all at once.
> - **AIOps is where the answers live** — not just dashboards, but the analysis."

**End on the offer / next step.** "If you want, we can run this same pipeline against one of your apps in a half-day workshop."

---

## Q&A talking points

| Question | Answer |
|---|---|
| *"How much code do we have to write?"* | OTel SDK + ~10 lines of init per service. Auto-instrumentation handles common frameworks. Helix Configurator (separate product) handles the routing config so app teams don't need to touch the collector. |
| *"What languages does OTel support?"* | Go, Java, Python, Node, .NET, Ruby, PHP, Rust all GA. C++, Swift, Erlang in beta. Coverage matches your stack. |
| *"What if we're already on Datadog / Splunk?"* | OTel data flows to them too — same instrumentation, different exporter. AIOps coexists; doesn't require ripping out what you have. |
| *"How does the cost compare?"* | Two-part answer: the OTel instrumentation is free / open source. Helix AIOps pricing is per-monitored-host or per-ingested-event depending on tier — let's get your specifics into a quote. |
| *"How does Helix handle sampling?"* | The collector supports tail-based sampling — capture 100% of error traces, sample successes. Saves cost while preserving incident fidelity. Configurable in the Configurator UI. |
| *"What about logs at scale?"* | OTel Logs SDK + collector → Helix. Logs are correlated to traces by `trace_id` automatically. Same routing pattern as traces. |
| *"How do we get from 'demo' to 'production'?"* | (1) Pick a pilot app. (2) Install the OTel SDK + Configurator-generated collector config. (3) Point at AIOps. ~1-2 weeks per app for typical microservices. |
| *"Does this work for k8s?"* | Yes — the OTel Operator deploys collectors as DaemonSets; Configurator generates k8s-ready manifests. Demo today is docker-compose for simplicity. |

---

## Recovery playbook (if something breaks during the demo)

**"The traffic generator UI isn't responding"**
- Cap-reached → wait 10s for in-flight requests to drain, then retry
- Container dead → `docker compose up -d traffic-gen` in another terminal
- Fall back: do the demo with `curl` from Tab 4 — `curl -X POST http://localhost:8086/api/scenarios/<id>/run` works the same

**"Jaeger UI is empty"**
- Collector buffered them — wait 10-15s, refresh
- Restart pipeline: `docker compose restart otel-collector jaeger` (you lose history; works as last resort)

**"Helix AIOps isn't showing the data"**
- Pivot to Jaeger for the demo, narrate the "imagine this in AIOps" version
- After call, troubleshoot the helix-gateway connection (`docker logs jaeger-hotrod-otel-collector-1 | grep helix`)
- Most common cause: tunnel URL expired; refresh in Configurator

**"The cascading_failure scenario isn't cascading enough"**
- It needs sustained load to build up. Make sure no other scenarios are eating the in-flight cap.
- Override defaults from the row drawer: `baseRps: 5, maxRps: 100, rampDuration: 30` for a faster, more dramatic curve.

**Worst case: stack is dead 30 seconds before the call.**
- `docker compose down && docker compose up -d --build`
- Should be back in 30-45 seconds; pre-warm by toggling happy_path on for ~30s then off
- If still broken, do the demo from Helix AIOps using your tenant's existing data — the OTel story is the same even without HotROD

---

## Variations by audience

**For an SRE / Ops audience:** spend more time on Act 4 (cascading failure). They care about MTTR and anomaly detection. Skip the synthetic-attribute filtering tangent.

**For an app-dev / platform-engineering audience:** spend more time on Act 1 (talking about the SDK and auto-instrumentation) and Act 3 (showing root-cause depth). They care about "do I have to rewrite my code."

**For an executive / buyer audience:** compress to 10 minutes. One scenario per Act, less drill-down. End with the cost / migration question — it's what they came for.

**For a technically dense / OTel-fluent audience:** show the collector config (`otel-collector-config.yaml`) and explain the spanmetrics connector. They'll appreciate seeing the moving parts.

---

## Post-demo follow-up assets

- Spec: [`docs/superpowers/specs/2026-05-22-traffic-generator-design.md`](../superpowers/specs/2026-05-22-traffic-generator-design.md)
- Enhancement spec: [`docs/superpowers/specs/2026-05-23-enhanced-instrumentation-design.md`](../superpowers/specs/2026-05-23-enhanced-instrumentation-design.md)
- Implementation plans (same dir under `plans/`)
- Architecture diagram (verbal — drawn during call, send a follow-up sketch)

If the prospect wants to run this themselves:
```bash
git clone <this-repo>
cd jaeger-hotrod
docker compose up -d
open http://localhost:8086
```
Then point them at the README for next steps.

# Slide Outline — OTel + Helix AIOps Customer Demo

**Pairs with** [`customer-demo-script.md`](customer-demo-script.md).

**Deck length:** 10 slides (~2-3 min of slides + 12-min live demo + 3-min Q&A = 20 min total).

**Visual style assumption:** clean, mostly-text slides. Helix brand if internal-presenting; neutral if external. Each slide is one idea.

---

## Slide 1 — Title

**Visual:** Helix AIOps logo + Open Telemetry logo. Single line below.

**Title:** From OpenTelemetry to Operational Insight

**Subtitle:** A live demo of standards-based observability landing in Helix AIOps

**Speaker note:** Set the room. "Quick intros, then 20 minutes including a live demo. Hold questions for the breaks I'll call out."

**Duration:** 30 seconds.

---

## Slide 2 — The problem

**Visual:** Two-panel split.
- Left: chaotic dashboard collage with arrows everywhere, captioned "Today"
- Right: clean AIOps event view, captioned "What you actually need"

**Headline:** Your apps emit signals. Your teams drown in dashboards.

**Bullets:**
- Three signals (traces, metrics, logs), three vendors, three integrations per app
- Each new tool is a new agent to deploy, a new SDK to learn, a new bill to pay
- When an incident happens, the right signal lives in a tool the on-call doesn't have open

**Speaker note:** This is the pain. Audience nods. Don't dwell — pivot to the solution.

**Duration:** 60 seconds.

---

## Slide 3 — The OTel + AIOps architecture

**Visual:** Diagram, left-to-right flow.

```
[Your apps]      [OTel Collector]       [Helix AIOps]
 OTel SDK   →    receive + route    →    ingest + analyze
            ←   (Configurator UI)        anomaly detection
            ←                            event correlation
                                         service map
                                         alert routing
```

**Headline:** One pipeline. Three signals. One destination.

**Bullets:**
- Apps emit OTel — open standard, free, no vendor lock-in
- Collector is the integration layer — fan out to AIOps + anything else you already have
- Helix AIOps turns the data into incidents your team can action

**Speaker note:** Position AIOps as the analysis layer on top of an open data substrate. Defuses the "lock-in" objection up front.

**Duration:** 90 seconds.

---

## Slide 4 — The three signals AIOps consumes

**Visual:** Three columns side-by-side.

| 🔍 Traces | 📊 Metrics | 📝 Logs |
|---|---|---|
| Per-request flow across services | RED — rate / errors / duration | Structured events with context |
| "Where did the 8-second latency come from?" | "Is error rate trending up?" | "What did the failing request actually say?" |
| Derived from app instrumentation | Derived from traces *or* emitted directly | Correlated to traces by trace_id |

**Headline:** AIOps needs all three. OTel makes all three free.

**Speaker note:** Common misconception — traces, metrics, and logs are separate concerns. With OTel they share context. Worth a beat.

**Duration:** 60 seconds.

---

## Slide 5 — What you're about to see

**Visual:** Architecture diagram from Slide 3, but with the demo stack labeled:
- "Your apps" → "HotROD microservices app (Jaeger reference)"
- "OTel Collector" → "otel-collector-contrib"
- "Helix AIOps" → labeled with your tenant URL

Plus a callout for "Traffic Generator" feeding the apps.

**Headline:** Live demo — real telemetry, four scripted scenarios

**Bullets (terse, don't dwell):**
- Healthy baseline → what "normal" looks like
- Error storm → root-cause depth via correlated traces + logs
- Black Friday → contention surfaced through span timing
- Cascading failure → real-time incident detection

**Speaker note:** Transition slide. Don't read the bullets — point at the diagram, say "I'll fire each of these. Watch what happens in AIOps in real time."

**Duration:** 30 seconds.

---

## ⏸ LIVE DEMO (12 min, no slides)

Follow [`customer-demo-script.md`](customer-demo-script.md). If using PowerPoint / Keynote, set this on a black slide that says **"DEMO"** so a stray mouse-shake doesn't reveal the next deck.

---

## Slide 6 — Recap of what you just saw

**Visual:** A 2x2 grid summarizing the four acts, with one screenshot or icon per quadrant.

**Headline:** Four signals, one pipeline, zero custom integrations

| | What you saw | Why it matters |
|---|---|---|
| **Act 1: Happy path** | Auto-instrumented traces across 4 services | Zero manual span code |
| **Act 2: Error storm** | Failed requests + correlated logs in one view | MTTR drops from hours to minutes |
| **Act 3: Black Friday** | Mutex contention visible in span timing | Root cause without guesswork |
| **Act 4: Cascading failure** | AIOps caught the pattern in seconds | Incidents detected before users notice |

**Speaker note:** Slow down here. The bullets are takeaways, not bragging. Pause for any questions before moving on.

**Duration:** 90 seconds.

---

## Slide 7 — Why OpenTelemetry, strategically

**Visual:** A row of vendor logos under a horizontal bar labeled "Your OTel-instrumented apps." Vendors include Helix AIOps, Datadog, Splunk, New Relic, Grafana, S3 / data lake.

**Headline:** Instrument once. Send anywhere. Switch any time.

**Bullets:**
- OTel is a CNCF graduated project — same governance as Kubernetes
- Every observability vendor either supports it natively or accepts OTLP via translator
- Migrating tools doesn't mean re-instrumenting apps — just change the collector exporter
- Your developers stop being responsible for vendor-specific SDKs

**Speaker note:** This is the strategic pitch. Even buyers who aren't sold on Helix specifically will accept that OTel is the right substrate. Plants the seed.

**Duration:** 60 seconds.

---

## Slide 8 — Why Helix AIOps on top of OTel

**Visual:** Bullet list, each row pairs an OTel capability with the Helix AIOps differentiator.

**Headline:** OTel gives you data. AIOps gives you answers.

| OTel signal | Helix AIOps adds |
|---|---|
| Trace spans | Automatic service-map generation + dependency change detection |
| Span timing | Anomaly detection on per-service / per-operation latency |
| Error attributes | Event correlation across services — dedupe noise, surface causes |
| Logs + traces | Cross-signal queries — "show errors with their root traces" |
| Custom attributes | Filterable by user.tier, geo, business unit — your hierarchy, not ours |

**Speaker note:** This is where you contrast with "just a dashboard." Datadog has dashboards; Helix has analysis. Lead with whichever of these matters most to *this* prospect — you may have learned from earlier in the call.

**Duration:** 90 seconds.

---

## Slide 9 — Getting started

**Visual:** A 3-step timeline graphic, left to right.

**Headline:** From OTel-zero to AIOps in three steps

**Steps:**
1. **Pick a pilot app.** One service, ideally with known reliability issues — gives you something to demonstrate against.
2. **Instrument with OTel.** SDK install + 10 lines of init. Helix Configurator generates the collector config for you.
3. **Point it at your AIOps tenant.** End-to-end visibility within a day. Pilot to production: 1-2 weeks.

**Footer line:** Helix offers a half-day workshop to walk your team through the pilot end-to-end.

**Speaker note:** Concrete next step. Don't leave the call without an ask. Adapt the bottom line to your sales motion (workshop / POC / trial / RFP).

**Duration:** 60 seconds.

---

## Slide 10 — Q&A / contact

**Visual:** Minimal. Helix logo, your name + email, optionally a QR code linking to a demo-bundle download or follow-up booking link.

**Headline:** Questions?

**Speaker note:** Open the floor. If silence, prompt with: "A question I usually get at this point is [pick from the Q&A appendix of the demo script]..." — that primes the room to ask theirs.

**Duration:** 3 minutes (the bulk of the Q&A).

---

## Optional slides (keep in backup, pull as needed)

### B1 — Sampling and cost control

For a CFO-adjacent or cost-sensitive room.

**Visual:** A "before / after" sampling diagram — 100% sample → "high cost"; tail-based sampling → "100% errors + 10% successes, fraction of the cost."

**Headline:** AIOps at the right cost — tail-based sampling in the collector

**Bullets:**
- Sample 100% of error traces — never miss an incident
- Sample 10% (or 1%) of successes — preserve baseline shape
- Configurable in the Helix Configurator UI — no collector YAML knowledge required
- Cost scales with what you care about, not what you emit

### B2 — Multi-cloud / hybrid deployment

For an enterprise-architecture audience.

**Visual:** Three deployment topologies side-by-side: SaaS-only, hybrid (collector on-prem, AIOps SaaS), fully on-prem (collector + Helix on-prem). Same OTel SDK everywhere.

**Headline:** Same instrumentation, your choice of deployment

**Bullets:**
- Collector runs anywhere — bare metal, k8s, ECS, on-prem
- Data plane (collector ↔ AIOps) is OTLP over TLS — works through firewalls
- Customer-controlled keys, residency-aware regions, no data leaves your boundary unless you say so

### B3 — Comparison: building your own vs. AIOps

For prospects evaluating "we'll just self-host Jaeger + Prometheus + Grafana."

**Visual:** Two-column comparison table.

| Build it yourself | Helix AIOps |
|---|---|
| Jaeger / Tempo / Elastic for traces | All three signals, one tenant |
| Prometheus + Mimir / Thanos for metrics | RED auto-derived from traces |
| Loki / Elasticsearch for logs | Correlated by trace_id automatically |
| Grafana for dashboards | Anomaly detection + event correlation |
| Operate, scale, upgrade, on-call all of it | We do that |
| Roughly 1-2 platform engineers full-time | Subscription |

**Speaker note:** Don't lead with this. Pull it out if the prospect raises "we'd rather build it." Real engineers know the operational cost — let them confirm it back to you.

---

## Speaker checklist

Print this and tape to your laptop.

- [ ] Tabs open: traffic-gen UI, Jaeger, Helix AIOps, terminal tail
- [ ] Pre-warmed by toggling happy_path on for ~30s, then off (5 min ago)
- [ ] AIOps tenant logged in, saved view ready
- [ ] Slides on the right monitor, demo on the laptop screen
- [ ] Mute notifications, Do Not Disturb on
- [ ] Backup: this slide deck PDF on a USB stick / in the cloud
- [ ] Backup: the demo script printed (or open on iPad) for in-call recovery
- [ ] Helix Configurator URL handy in case someone asks to see the routing UI
- [ ] Know your prospect's name(s) and what they care about (decided in the prep call)

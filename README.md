# Hot R.O.D. - Rides on Demand

This is a demo application that consists of several microservices and illustrates the use of the OpenTelemetry API & SDK. It can be run standalone, but requires Jaeger backend to view the traces.

## Features

* Discover architecture of the system via a data-driven dependency diagram.
* View request timeline & errors, understand how the app works.
* Find sources of latency and lock contention (queueing).
* Highly contextualized logging.
* Baggage propagation support.
* Use [opentelemetry-go-contrib](https://github.com/open-telemetry/opentelemetry-go-contrib) open source libraries to instrument HTTP and gRPC requests with minimal code changes.

### OpenTelemetry signals

All three signals are emitted by the Go services over OTLP:

| Signal | What the demo shows |
|---|---|
| **Traces** | `otelhttp`/`otelgrpc` auto-instrumentation, manual spans for MySQL/Redis, span events for logs, `RecordError`, and span **links** on driver-lookup retries. |
| **Metrics** | The OTel Metrics SDK (`sdk/metric`) exports counters and histograms with OTLP. The `rpcmetrics` span processor derives `hotrod.server.requests`, `hotrod.server.request.duration` (histogram) and `hotrod.server.response.status_code`, and `otelgrpc` emits its native `rpc.*` metrics. |
| **Logs** | Zap records are also emitted through the OTel Logs SDK with `trace_id`/`span_id` attached, so a log line pivots straight to its trace. |

**Exemplars.** Metrics are recorded with the active span context and the SDK is
configured with `exemplar.TraceBasedFilter`, so datapoints carry a `trace_id`
exemplar — a latency spike in a dashboard links to a real request.

**Baggage → span attributes.** `pkg/tracing/baggageprocessor.go` is a span
processor that copies selected baggage members onto every span, so
scenario/correlation keys are queryable in a backend instead of being
context-only. Configure the keys with `OTEL_BAGGAGE_SPAN_ATTRIBUTES`
(comma-separated, default: `scenario.id,scenario.run_id,scenario.mode,tg.clean,tg.fast_customer,tg.cascade`).

**Exceptions.** Failures use typed errors (`pkg/exceptions`) so `exception.type`
is a stable name instead of the catch-all `errors.errorString` that plain
`errors.New` produces. Every typed error also carries a coarse
`error.category` (`not_found`, `unavailable`, `timeout`, …) and an
`error.handled` flag, attached both to the span's `exception` event and to the
matching log record.

| `exception.type` | `error.category` | `error.handled` | Scenario |
|---|---|---|---|
| `CustomerNotFoundError` | `not_found` | false | `error_storm` |
| `DatabaseUnavailableError` | `unavailable` | false | `cascading_failure` |
| `RedisTimeoutError` | `timeout` | true (retried) | `flaky_downstream` |
| `NoRouteAvailableError` | `not_found` | false | — |
| `DatabaseQueryTimeoutError` | `timeout` | false | `error_zoo` (`chaos.db_timeout=1`) |
| `LockAcquisitionTimeoutError` | `contention` | false | `error_zoo` (`chaos.lock_timeout=1`) |
| `DriverProfileCorruptError` | `internal` | false | `error_zoo` (`chaos.driver_corrupt=1`) |
| `NoDriversAvailableError` | `not_found` | false | `error_zoo` (`chaos.no_drivers=1`) |
| `WorkerPoolExhaustedError` | `saturation` | false | `error_zoo` (`chaos.pool_exhausted=1`) |
| `SyntheticChaosError` | `chaos` | false | `delay` / `errorRate` knobs (any scenario) |

Three pieces make this dashboard-friendly:

* `pkg/tracing/excmetrics` turns `exception` span events into the
  `hotrod.exceptions` counter (tagged with `exception.type`, `error.category`,
  `error.handled`, `span.name`) with trace **exemplars**, so a dashboard charts
  rate-by-type and jumps to a failing request.
* The collector trims the Go package prefix from `exception.type`, turning
  `.../pkg/exceptions.CustomerNotFoundError` into `CustomerNotFoundError`.
* Across an HTTP hop the type is advertised in the `X-Hotrod-Exception-Type`
  response header and rebuilt by the caller, so the frontend reports the same
  exception type as the customer service.

**Browser RUM.** The HotROD page loads a small OpenTelemetry browser bundle
(`services/frontend/web_assets/otel-browser.js`, built from `browser-otel/`).
It instruments page load, clicks, `fetch` and `XHR`, injects the W3C
`traceparent` header on `/dispatch`, and exports spans as service
`hotrod-browser` directly to the collector. A click therefore becomes the
**root** of the end-to-end trace, with `Request Ride` in the frontend as its
child. It also emits the signals the BMC Helix **OTel RUM Overview** dashboard
reads: `session_id` on every span (30-minute rolling session), Core Web Vitals
as `web-vital-{LCP,INP,CLS,FCP,TTFB}` spans with `web_vital.*` attributes,
`js.runtime.error` spans for JS errors, `resource.load.error` spans for failed
resource loads, and long-task spans. The endpoint and identity are configured in
`web_assets/index.html` via `window.HOTROD_OTEL`; see
[`browser-otel/README.md`](browser-otel/README.md) for rebuilding the bundle.

**Metrics visibility.** The collector exposes everything in its metrics
pipeline (SDK metrics plus the `spanmetrics` connector's RED metrics) on
<http://localhost:8889/metrics> in Prometheus format.

---

## Orchestration & Running

### Run everything via `docker compose`

Build and launch the stack inside the workspace:

```bash
docker compose up -d --build
```

This starts:
* **HotROD application:** http://localhost:8085
* **Traffic Generator:** http://localhost:8089 (control room scenario dashboard)
* **Jaeger UI:** http://localhost:16686
* **OpenTelemetry Collector:** receiving traces, metrics and logs on ports `4317` (gRPC) and `4318` (HTTP), exposing processed metrics at <http://localhost:8889/metrics>

To shut down:
```bash
docker compose down
```

### Run everything in Kubernetes

```bash
kustomize build ./kubernetes | kubectl apply -f -
kubectl port-forward -n example-hotrod service/example-hotrod 8080:frontend
# In another terminal
kubectl port-forward -n example-hotrod service/jaeger 16686:frontend
```

---

## Traffic Generator

A separate Node.js service running at <http://localhost:8089> that fires curated traffic patterns at HotROD and emits its own OTel traces.

### Scenarios

| Scenario | Mode | Demonstrates |
|---|---|---|
| `baseline` | sustained | Fully clean traffic — uses `tg.clean=1` baggage to skip hotrod's synthetic delays and 1-in-5 Redis flake. |
| `error_storm` | sustained | Error spans, 500 propagation. |
| `flaky_downstream` | sustained | Built-in 1-in-5 Redis timeout. |
| `black_friday` | burst | MySQL mutex queueing on one customer. |
| `route_saturation` | burst | Route worker pool saturation. |
| `mixed_load` | sustained | Ambient demo traffic. |
| `cascading_failure` | ramp | Concurrency ramp 1 → 50 over 60s. |
| `error_zoo` | sustained | Every failure mode on rotation — one stream that fills an exceptions dashboard with many `exception.type`s. |

### Running the Tests

To run the traffic generator's local unit tests:

```bash
cd traffic-gen && npm test
```

---

## Local Hotrod Patches

This project builds HotROD from the upstream Jaeger source ([Dockerfile.hotrod](Dockerfile.hotrod)) with a **local patch** that lets the traffic generator's `baseline` scenario produce fully-clean traces. Other scenarios remain untouched, preserving their synthetic faults (mutex queueing, Redis flakes, etc.).

### Mechanism

A new OTel baggage key, `tg.clean=1`, is honored by the patched HotROD code paths. When set on an inbound request:

* **MySQL customer query** ([`services/customer/database.go`](services/customer/database.go)) — skips both the mutex and the 300ms artificial delay.
* **Redis driver lookups** ([`services/driver/redis.go`](services/driver/redis.go)) — skips the synthetic 10–20ms delays and the 1-in-5 timeout flake.
* **Route calc** ([`services/route/server.go`](services/route/server.go)) — skips the 50ms synthetic delay.

Hotrod's existing baggage propagation carries this value across the entire service mesh, so the patch triggers on all services via the single baggage flag set on the incoming request.

### Fault-injection baggage keys

The `error_zoo` scenario draws one of these per request; each is a normal W3C baggage key, so you can also set any of them by hand:

| Baggage key | Effect |
|---|---|
| `chaos.db_timeout=1` | Customer query exceeds its deadline (`DatabaseQueryTimeoutError`) |
| `chaos.lock_timeout=1` | Gives up waiting for the customer-table lock (`LockAcquisitionTimeoutError`) |
| `chaos.driver_corrupt=1` | Redis returns an unreadable driver record (`DriverProfileCorruptError`, not retried) |
| `chaos.no_drivers=1` | Geo lookup returns no drivers (`NoDriversAvailableError`) |
| `chaos.pool_exhausted=1` | Route fan-out pool has no free worker (`WorkerPoolExhaustedError`) |
| `tg.cascade=1` | Customer database considered down (`DatabaseUnavailableError`) |
| `chaos.delay=<ms>` | Simulated network latency, slept inside the frontend client span (`pkg/tracing/delay.go`) |


## Running a Helix trace demo

Three controls exist so the trace store has something worth showing. All of them
are additive; nothing changes for a normal run.

### 1. Latency you can see between services

`chaos.delay=<ms>` is honoured inside the **client** span on the frontend call to
the customer service (`pkg/tracing/delay.go`). The callee's server span stays fast,
so the delay appears as the gap between the two, which is the network latency an
SRE cannot attribute from application spans. It is also what produces traces over
ten seconds, since the traffic generator's own delay previously slept in a span
that is dropped from the Helix pipeline.

```bash
# 12 s of simulated network latency, about 12.7 s of trace
curl -H 'baggage: chaos.delay=12000' 'http://localhost:8081/dispatch?customer=123'
```

In the traffic generator UI this is the `delay` field on any run. The value is
clamped to 120 s and is cancelled if the request context ends first.

### 2. Scenario rotation

A demo that asks "is this slower than this morning?" needs two windows with
different behaviour. `traffic-gen/demo-day.sh` cycles baseline, flaky downstream,
error storm and mixed load on a timer:

```bash
./traffic-gen/demo-day.sh                      # localhost:8089, ten minutes each
./traffic-gen/demo-day.sh http://host:8089 300 # five minutes each
```

Ctrl-C stops every scenario. The resulting history has a calm window, a
handled-failure window and a failing window, which is what a window comparison
needs.

### 3. A browser root span

The receiver allows browser origins, and `web_assets/index.html` exports as
`hotrod-browser`. Opening `http://localhost:8081` and clicking a ride makes the
click the root of the trace, with `Request Ride` as its child. Traffic generated
through the API has no browser root, so this only appears when the page is used.

### Auditing Patches

All patched locations are tagged with a `// LOCAL PATCH (hotrod):` comment. To audit the diff vs upstream, run:

```bash
grep -rn 'LOCAL PATCH' services/
```

# Hot R.O.D. - Rides on Demand

This is a demo application that consists of several microservices and illustrates the use of the OpenTelemetry API & SDK. It can be run standalone, but requires Jaeger backend to view the traces.

## Features

* Discover architecture of the system via a data-driven dependency diagram.
* View request timeline & errors, understand how the app works.
* Find sources of latency and lock contention (queueing).
* Highly contextualized logging.
* Baggage propagation support.
* Use [opentelemetry-go-contrib](https://github.com/open-telemetry/opentelemetry-go-contrib) open source libraries to instrument HTTP and gRPC requests with minimal code changes.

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
* **OpenTelemetry Collector:** receiving traces and metrics on ports `4317` and `4318`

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

### Auditing Patches

All patched locations are tagged with a `// LOCAL PATCH (hotrod):` comment. To audit the diff vs upstream, run:

```bash
grep -rn 'LOCAL PATCH' services/
```

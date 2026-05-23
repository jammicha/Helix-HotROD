# Local hotrod patches

This project builds hotrod from upstream jaeger source ([Dockerfile.hotrod](Dockerfile.hotrod))
with a **local patch** that lets the traffic-generator's `baseline` scenario produce
fully-clean traces. Other scenarios are untouched — their stories (mutex queueing,
Redis flakes, etc.) are preserved.

## Mechanism

A new OTel baggage key, `tg.clean=1`, is honored by patched hotrod code paths.
When set on an inbound request:

- **MySQL customer query** ([`services/customer/database.go`](services/customer/database.go)) — skips both the mutex and the 300ms artificial delay
- **Redis driver lookups** ([`services/driver/redis.go`](services/driver/redis.go)) — skips the synthetic 10–20ms delays and the 1-in-5 timeout flake
- **Route calc** ([`services/route/server.go`](services/route/server.go)) — skips the 50ms synthetic delay

Hotrod's existing baggage propagation (registered in `pkg/tracing/init.go` via the
W3C `Baggage{}` propagator) carries the value across the entire service mesh, so
the patch fires in customer, driver, and route — all triggered by the single
flag set on the incoming HTTP request.

The traffic-generator's [`baseline` scenario](traffic-gen/src/scenarios.js) declares
`clean: true`. The runner reads this and adds `tg.clean=1` to the baggage entries.
No other scenario sets it.

## Search for "LOCAL PATCH"

All patched locations are tagged with a `// LOCAL PATCH (jaeger-hotrod):` comment.
To audit the diff vs upstream:

```bash
grep -rn 'LOCAL PATCH' services/
```

## Building

```bash
docker compose build hotrod      # clones jaeger@main, overlays our files, compiles
docker compose up -d hotrod
```

To pin a specific jaeger version (in case `main` breaks the build):

```bash
JAEGER_REF=v2.14.0 docker compose build hotrod
```

Or edit `docker-compose.yml` to set the default `JAEGER_REF` arg.

## To revert to the official upstream image

In [`docker-compose.yml`](docker-compose.yml), comment out the `build:` block on
the `hotrod` service and uncomment the `image:` line:

```yaml
  hotrod:
    # build:
    #   context: .
    #   dockerfile: Dockerfile.hotrod
    #   args:
    #     JAEGER_REF: ${JAEGER_REF:-main}
    image: ${REGISTRY:-}jaegertracing/example-hotrod:${HOTROD_VERSION:-latest}
```

Then `docker compose up -d hotrod`. Traffic from `baseline` will once again show
hotrod's intrinsic 300ms MySQL delay + 1-in-5 Redis flake.

## Re-pulling upstream `examples/hotrod`

If you re-pull the upstream `examples/hotrod` snapshot from jaegertracing/jaeger,
the patches in `services/customer/database.go`, `services/driver/redis.go`, and
`services/route/server.go` will be overwritten.

To re-apply, find each `delay.Sleep(...)` / `r.checkError()` / mutex-acquire site
and wrap it in:

```go
if tracing.BaggageItem(ctx, "tg.clean") != "1" {
    // existing delay/flake code
}
```

Each file already imports `pkg/tracing` so no new imports are needed.

## Verifying

```bash
# Direct curl — should be ~700ms without baggage, ~15ms with
time curl -sS "http://localhost:8085/dispatch?customer=123" > /dev/null
time curl -sS -H 'baggage: tg.clean=1' "http://localhost:8085/dispatch?customer=123" > /dev/null
```

Through the generator, baseline traces should average <20ms; black_friday and
flaky_downstream should still show their characteristic slowness.

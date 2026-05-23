# Enhanced Instrumentation — Design Spec

**Status:** Approved verbally; proceed to plan
**Date:** 2026-05-23
**Builds on:** [`2026-05-22-traffic-generator-design.md`](2026-05-22-traffic-generator-design.md)

---

## 1. Context

The traffic-generator v1 emits clean trace trees with `scenario.id` / `scenario.run_id` / `scenario.mode` on the root span and `scenario.target_customer_id` / `scenario.iteration` on iteration spans. End-to-end stitching to hotrod works via auto-injected `traceparent`.

But the demo story is shallow:

- Hotrod's downstream spans (customer / driver / route / mysql / redis) carry no scenario context. You can't filter Jaeger by "show me all spans from a `black_friday` run."
- Iteration spans have no event timeline beyond the auto-instrumented HTTP CLIENT child — no markers for queue, dispatch, response.
- All iterations look identical: same hardcoded customer pool, no synthetic attributes that vary by request.
- No RED metrics derived from traces — Jaeger 2.x's Monitor tab is empty.
- No logs correlated with traces.

This spec adds five enhancements that fix all five gaps without changing hotrod.

## 2. Goals

- **Rich filterability** in Jaeger: be able to query "black_friday runs" or "gold-tier users from eu-west" and get full trace trees.
- **Visible event timeline** on iteration spans — queue, dispatch, response markers.
- **Realistic span attribute variety** for enterprise-feel filtering demos.
- **Free RED metrics** from existing traces via collector config.
- **Correlated logs** alongside traces for end-to-end stories.

## Non-goals

- Modifying hotrod source.
- Adding new scenarios.
- New persistence or auth.
- Production-grade metrics design (this is a demo).

## 3. Enhancement 1 — Baggage propagation

W3C OTel baggage is a key→value bag attached to context and propagated via the `baggage` HTTP header. Hotrod's Go OTel instrumentation reads incoming baggage and attaches it as span attributes on EVERY server-side span it creates downstream.

### Design

In `runner.js`'s `fireOne`, before calling `fetch`:

1. Build a `Baggage` from current scenario context: `scenario.id`, `scenario.run_id`, `scenario.mode`
2. Set it on the active context via `propagation.setBaggage(context.active(), baggage)`
3. Run the `fetch` call inside `context.with(ctxWithBaggage, ...)`

The auto-instrumented HTTP/undici client uses the global propagator (which includes `W3CBaggagePropagator` by default with `getNodeAutoInstrumentations`), so the `baggage` header is auto-injected.

### Result

Every hotrod span (frontend, customer, driver, route, mysql, redis) will have:
- `scenario.id=black_friday`
- `scenario.run_id=01HXX...`
- `scenario.mode=burst`

Jaeger queries on `scenario.id=black_friday` return ALL participating spans across all services, not just the traffic-gen iteration.

## 4. Enhancement 2 — Span events on iteration

Add `addEvent` calls on the iteration span at meaningful moments:

| Event name | When | Attributes |
|---|---|---|
| `request.enqueued` | At start of `fireOne`, before any work | — |
| `request.dispatched` | Just before `fetch` | `http.url` (just path + query) |
| `response.received` | After `fetch` resolves | `http.status_code` |

For cap-blocked requests in sustained / ramp mode: today, `request.refused_safety_cap` is added directly to the root span. Move to a thin stub iteration span (one span per refused tick) so it's visible in the iteration timeline at the right time, not collapsed onto the root.

### Result

Each iteration span shows event markers on the Jaeger timeline view. Burst story becomes self-narrating: "queued at T+0, dispatched at T+12ms (waiting in p-limit queue), response at T+248ms (slow customer DB)."

## 5. Enhancement 3 — Synthetic attributes on iteration

Add 4 attributes to every iteration span, generated per-request:

| Attribute | Value source |
|---|---|
| `user.tier` | Weighted random: 60% `bronze`, 30% `silver`, 10% `gold` |
| `geo.region` | Uniform random from `[us-east-1, us-west-2, eu-west-1, ap-southeast-1]` |
| `session.id` | New ULID per iteration |
| `device.type` | Uniform random from `[mobile, desktop, tablet]` |

### Design

New module `src/synthetic.js` (~30 lines) exposes one function:

```js
export function syntheticAttributes() {
  return {
    'user.tier': pickWeighted([['bronze', 0.6], ['silver', 0.3], ['gold', 0.1]]),
    'geo.region': pickRandom(['us-east-1', 'us-west-2', 'eu-west-1', 'ap-southeast-1']),
    'session.id': ulid(),
    'device.type': pickRandom(['mobile', 'desktop', 'tablet']),
  };
}
```

Wire into `fireOne` — pass to `withIteration` as additional attributes, or `span.setAttributes(syntheticAttributes())` after span start.

Combined with baggage (Enhancement 1), these attributes ALSO propagate downstream if added to baggage — but we don't propagate them, only attach on the iteration span. This keeps the baggage payload small and avoids hotrod spans being cluttered with attributes that don't make sense in their context.

### Result

"Find slow requests for gold-tier users in eu-west" becomes a real Jaeger query that returns results.

## 6. Enhancement 4 — spanmetrics connector in collector

Add the `spanmetrics` connector in `otel-collector-config.yaml`. This is a one-config-block change that emits RED metrics (rate / error rate / duration histogram) from every incoming trace span.

### Design

```yaml
connectors:
  spanmetrics:
    histogram:
      explicit:
        buckets: [10ms, 50ms, 100ms, 500ms, 1s, 5s]
    dimensions:
      - name: http.method
      - name: http.status_code
    metrics_flush_interval: 15s

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlp/jaeger, debug, otlphttp/helix_sidecar, spanmetrics]  # NEW: spanmetrics

    metrics:
      receivers: [otlp, spanmetrics]  # NEW: spanmetrics receiver
      processors: [batch]
      exporters: [otlp/jaeger, debug, otlphttp/helix_sidecar]
```

Preserves the user's existing `otlphttp/helix_sidecar` exporter and the three-way fanout — just adds spanmetrics as an additional exporter on traces + receiver on metrics.

### Result

Jaeger 2.x's Monitor tab populates with per-service RED metrics derived from traces. Helix-gateway gets the same metric stream. Zero application-side code changes.

## 7. Enhancement 5 — OTel logs SDK

Wire up structured log emission with automatic trace correlation.

### Design

**Dependencies:** add `@opentelemetry/sdk-logs` and `@opentelemetry/exporter-logs-otlp-http` to `package.json`.

**`src/otel.js`** — extend `startOtel()` to also init `LoggerProvider`:

```js
import { LoggerProvider, BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { logs } from '@opentelemetry/api-logs';

// inside startOtel():
const loggerProvider = new LoggerProvider({ resource });
loggerProvider.addLogRecordProcessor(new BatchLogRecordProcessor(new OTLPLogExporter({
  url: `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318'}/v1/logs`,
})));
logs.setGlobalLoggerProvider(loggerProvider);
```

**`src/log.js`** — thin helper:

```js
import { logs, SeverityNumber } from '@opentelemetry/api-logs';

const logger = logs.getLogger('traffic-generator');

function emit(severity, body, attributes = {}) {
  logger.emit({
    severityNumber: severity,
    body,
    attributes,
    // trace_id/span_id auto-attached from active context
  });
}

export const log = {
  info: (body, attrs) => emit(SeverityNumber.INFO, body, attrs),
  warn: (body, attrs) => emit(SeverityNumber.WARN, body, attrs),
  error: (body, attrs) => emit(SeverityNumber.ERROR, body, attrs),
};
```

**Wire into `runner.js`** — emit logs at:

| Event | Severity | Body | Attributes |
|---|---|---|---|
| Scenario start | INFO | `scenario.<id> started` | `scenario.id`, `scenario.run_id`, `scenario.mode` |
| Iteration dispatch | INFO | `request dispatched (customer=<id>)` | `scenario.target_customer_id`, `user.tier`, `geo.region` |
| Iteration response | INFO/WARN | `response <status>` | `http.status_code` (WARN if >= 400) |
| Hotrod unreachable trip | WARN | `hotrod_unreachable: stopping <id>` | `scenario.id`, `consecutive_failures` |
| Scenario stop | INFO | `scenario.<id> stopped` | `scenario.id`, `scenario.run_id` |

Each log carries trace context automatically since calls happen inside active span contexts.

### Caveats

- **Jaeger v2 with in-memory storage** accepts logs over OTLP but may not display them in the trace view. The user's helix-gateway likely will. Both flow through the collector's fanout.
- **Log volume** at high RPS (e.g., 50 rps ramp) could be noisy. Mitigation: keep messages tight; don't log every internal state change.

### Result

A burst trace in helix-gateway shows correlated log entries inline with the spans. "Find traces for scenario error_storm" cross-references the log lookups too.

## 8. Out of scope

These were considered and explicitly NOT included in this round:

- Metrics SDK from the generator itself (RED is now covered by spanmetrics connector — no need to also emit from the app)
- Span links between iteration spans of the same run (cosmetic — sibling structure is fine)
- Exemplars on metrics (depends on storage backend; collector + Jaeger in-memory don't fully support)
- Probabilistic / tail sampling (interesting but a separate concern; doesn't add trace richness)
- Custom resource detection (k8s, cloud) — we're local

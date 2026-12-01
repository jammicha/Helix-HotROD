# Browser OpenTelemetry bundle

The HotROD frontend page (`services/frontend/web_assets/index.html`) loads
`otel-browser.js`, a self-contained bundle that instruments the browser and
exports spans over OTLP/HTTP.

It is built from `src/otel.js` and committed to
`services/frontend/web_assets/otel-browser.js` because the Go `//go:embed`
directive needs the asset at build time.

## What it does

It implements the contract in the BMC Helix "OTel RUM Overview" guide, which is
what the dashboard panels query:

| Panel area | Contract |
|---|---|
| Filters / most panels | `service.name`, `service.namespace` |
| Sessions | `session_id` attribute on every span (30-minute rolling session) |
| Page views / page-load timing | auto-instrumented document-load spans |
| Core Web Vitals | spans named `web-vital-LCP`, `web-vital-INP`, `web-vital-CLS`, `web-vital-FCP`, `web-vital-TTFB` with `web_vital.name` / `web_vital.value` / `web_vital.rating` / `web_vital.delta` / `web_vital.navigation_type` and `page` |
| JS errors | spans named `js.runtime.error` (+ `exception.*`, `status=ERROR`) |
| Failed resource loads | spans named `resource.load.error` with `url.full` |
| API calls | auto-instrumented `fetch` / `XMLHttpRequest` spans |
| Clicks and long tasks | user-interaction + `longtask` spans (Chromium) |

Additional behaviour:

- Uses `ZoneContextManager` so trace context survives jQuery/XHR async
  boundaries, and injects the W3C `traceparent` header on same-origin requests
  — a click is the **root** of the end-to-end trace and `Request Ride` in the
  frontend is its child.
- Adds `browser.platform`, `browser.language`, `browser.mobile`,
  `browser.brands` resource attributes for browser/device panels.
- Records zone.js-handled promise rejections as `js.runtime.error` too.

Optional `businessService` in `window.HOTROD_OTEL` adds a `business_service`
resource attribute for backends that map business services from an attribute
instead of their own entity configuration.

## Configuration

`index.html` sets the endpoint before loading the bundle:

```html
<script>
  window.HOTROD_OTEL = {
    endpoint: 'http://localhost:4332/v1/traces',
    serviceName: 'hotrod-browser',
    environment: 'production',
  };
</script>
```

docker-compose publishes the collector's OTLP/HTTP receiver on host port
`4332` (`4332:4318`), which is why that is the default. The collector allows
CORS from any origin on that receiver (see `otel-collector-config.yaml`).

In Kubernetes the page cannot reach `localhost:4332`; override
`window.HOTROD_OTEL.endpoint` (or front the collector with an ingress) to match
that environment.

## Rebuilding

```bash
cd browser-otel
npm install      # .npmrc sets legacy-peer-deps (OTel JS peer ranges clash)
npm run build    # writes ../services/frontend/web_assets/otel-browser.js
```

Then rebuild the hotrod image so the embedded asset is updated:

```bash
docker compose build hotrod && docker compose up -d
```

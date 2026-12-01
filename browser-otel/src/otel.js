// Browser-side OpenTelemetry bootstrap for the HotROD frontend.
//
// Implements the span/attribute contract documented in the BMC Helix
// "OTel RUM Overview" guide (OTEL_RUM_GUIDE.md) so the RUM dashboard panels
// resolve:
//   filters        -> service.name / service.namespace
//   sessions       -> session_id (on every span)
//   page views     -> document-load spans
//   web vitals     -> web-vital-{LCP,INP,CLS,FCP,TTFB} + web_vital.*
//   JS errors      -> js.runtime.error
//   resource fails -> resource.load.error
//   API calls      -> fetch / XHR spans
//   clicks/long    -> user-interaction + long-task spans
//
// Bundled by esbuild into services/frontend/web_assets/otel-browser.js.
// Configuration comes from window.HOTROD_OTEL (set in the page).
import { SpanStatusCode } from '@opentelemetry/api';
import { getWebAutoInstrumentations } from '@opentelemetry/auto-instrumentations-web';
import { ZoneContextManager } from '@opentelemetry/context-zone';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { registerInstrumentations } from '@opentelemetry/instrumentation';
import { LongTaskInstrumentation } from '@opentelemetry/instrumentation-long-task';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, WebTracerProvider } from '@opentelemetry/sdk-trace-web';
import { onCLS, onFCP, onINP, onLCP, onTTFB } from 'web-vitals';

const cfg = window.HOTROD_OTEL || {};

// 1. Settings ---------------------------------------------------------------
const SERVICE_NAME = cfg.serviceName || 'hotrod-browser'; // OTel Service filter
const SERVICE_NAMESPACE = cfg.namespace || 'hotrod'; // OTel Namespace filter
const SERVICE_VERSION = '1.0.0';
// docker-compose publishes the collector's OTLP/HTTP receiver on host 4332.
const COLLECTOR_URL = cfg.endpoint || 'http://localhost:4332/v1/traces';

// 2. Session id: one per visit, shared by tabs, renewed after 30 min idle.
const SESSION_KEY = 'hotrod.rum.session';
const SESSION_IDLE_MS = 30 * 60 * 1000;
const USER_AGENT = navigator.userAgent || '';
let session = null;

// Minimal UA parsing so the Browsers/Devices panels have the attributes they
// filter on (browser.name / browser.version / device.type / user_agent.original).
function parseBrowser(ua) {
  const match = (re) => {
    const m = ua.match(re);
    return m ? m[1] : '';
  };
  let name = 'Unknown';
  let version = '';
  if (/Edg\//.test(ua)) {
    name = 'Edge';
    version = match(/Edg\/([\d.]+)/);
  } else if (/OPR\//.test(ua)) {
    name = 'Opera';
    version = match(/OPR\/([\d.]+)/);
  } else if (/Chrome\//.test(ua) && !/Chromium/.test(ua)) {
    name = 'Chrome';
    version = match(/Chrome\/([\d.]+)/);
  } else if (/Firefox\//.test(ua)) {
    name = 'Firefox';
    version = match(/Firefox\/([\d.]+)/);
  } else if (/Version\/[\d.]+.*Safari\//.test(ua)) {
    name = 'Safari';
    version = match(/Version\/([\d.]+)/);
  }
  let deviceType = 'desktop';
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(ua)) {
    deviceType = 'tablet';
  } else if (/Mobi|iPhone|iPod|Android.*Mobile/i.test(ua)) {
    deviceType = 'mobile';
  }
  return { name, version, deviceType };
}

const browser = parseBrowser(USER_AGENT);

function sessionId() {
  const now = Date.now();
  try {
    session = JSON.parse(localStorage.getItem(SESSION_KEY)) ?? session;
  } catch {
    // Storage blocked: keep the session in memory.
  }
  if (!session?.id || now - session.lastSeen > SESSION_IDLE_MS) {
    session = {
      id: window.crypto?.randomUUID?.() ?? `${now.toString(36)}-${Math.random().toString(36).slice(2)}`,
    };
  }
  session.lastSeen = now;
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Storage blocked: keep the session in memory.
  }
  return session.id;
}

// The dashboard's Sessions panel reads `session_id` from span attributes.
const sessionIdProcessor = {
  onStart: (span) => {
    span.setAttribute('session_id', sessionId());
    // Some device panels read the user agent from the span, not the resource.
    span.setAttribute('http.user_agent', USER_AGENT);
    // Page-view panels group document-load spans by page; the document-load
    // instrumentation doesn't add that attribute itself.
    if (span.name === 'documentLoad' || span.name === 'documentFetch') {
      span.setAttribute('page', window.location.pathname);
    }
  },
  onEnd: () => {},
  forceFlush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
};

// 3. Resource: app identity used by the dashboard filters.
const resourceAttributes = {
  'service.name': SERVICE_NAME,
  'service.namespace': SERVICE_NAMESPACE,
  'service.version': SERVICE_VERSION,
  'deployment.environment': cfg.environment || 'production',
  'browser.platform': navigator.userAgentData?.platform || navigator.platform || 'unknown',
  'browser.language': navigator.language || 'unknown',
  'browser.mobile': browser.deviceType !== 'desktop',
  'browser.name': browser.name,
  'browser.version': browser.version,
  'device.type': browser.deviceType,
  'user_agent.original': USER_AGENT,
};
// Optional: only needed when Helix maps business services from an attribute
// rather than its own entity configuration.
if (cfg.businessService) {
  resourceAttributes['business_service'] = cfg.businessService;
}
if (navigator.userAgentData?.brands) {
  resourceAttributes['browser.brands'] = navigator.userAgentData.brands
    .map((b) => `${b.brand} ${b.version}`)
    .join(', ');
}

const provider = new WebTracerProvider({
  resource: resourceFromAttributes(resourceAttributes),
  spanProcessors: [
    sessionIdProcessor,
    new BatchSpanProcessor(new OTLPTraceExporter({ url: COLLECTOR_URL }), {
      // Ship interactions promptly rather than waiting for a full batch.
      scheduledDelayMillis: 1000,
      maxExportBatchSize: 10,
    }),
  ],
});

// ZoneContextManager keeps trace context across jQuery/XHR async boundaries,
// so the click span parents the /dispatch request.
provider.register({ contextManager: new ZoneContextManager() });

// 4. Page loads, resources, fetch/XHR, clicks and long tasks.
// Browser HTTP spans carry url.full but not url.path, which is what endpoint
// tables group on. Derive it (plus http.route) from the request URL.
function addEndpointAttributes(span, rawUrl) {
  try {
    const url = new URL(rawUrl, window.location.href);
    if (url.pathname) {
      span.setAttribute('url.path', url.pathname);
      span.setAttribute('http.route', url.pathname);
    }
  } catch {
    // ignore malformed URLs
  }
}

registerInstrumentations({
  instrumentations: [
    getWebAutoInstrumentations({
      '@opentelemetry/instrumentation-document-load': {},
      '@opentelemetry/instrumentation-user-interaction': { eventNames: ['click'] },
      '@opentelemetry/instrumentation-fetch': {
        applyCustomAttributesOnSpan: (span, request) => {
          addEndpointAttributes(span, typeof request === 'string' ? request : request.url);
        },
      },
      '@opentelemetry/instrumentation-xml-http-request': {
        applyCustomAttributesOnSpan: (span, xhr) => {
          addEndpointAttributes(span, xhr.responseURL || '');
        },
      },
    }),
    new LongTaskInstrumentation(),
  ],
});

const tracer = provider.getTracer('hotrod-rum');

// 4b. Page views. The RUM dashboard counts `navigation` spans, not document
// loads, so emit one for the initial page. Exposed for future SPA routes.
function trackOtelNavigation(pathname = window.location.pathname) {
  const span = tracer.startSpan('navigation', {
    attributes: { page: pathname, 'url.path': pathname },
  });
  span.end();
}
window.trackOtelNavigation = trackOtelNavigation;
trackOtelNavigation();

// 5. Core Web Vitals: one span per metric named web-vital-LCP, web-vital-INP…
function setAttributeIfPresent(span, key, value) {
  if (value !== undefined && value !== null && value !== '') {
    span.setAttribute(key, value);
  }
}

function recordVital(metric) {
  const span = tracer.startSpan(`web-vital-${metric.name}`);
  span.setAttribute('web_vital.name', metric.name);
  span.setAttribute('web_vital.value', metric.value);
  span.setAttribute('page', window.location.pathname);
  setAttributeIfPresent(span, 'web_vital.id', metric.id);
  setAttributeIfPresent(span, 'web_vital.rating', metric.rating);
  setAttributeIfPresent(span, 'web_vital.delta', metric.delta);
  setAttributeIfPresent(span, 'web_vital.navigation_type', metric.navigationType);
  span.end();
}

// reportAllChanges keeps INP/CLS flowing during the session instead of only on
// page hide, which is what the p75 panels need on a short demo.
const vitalObservers = [
  [onLCP, {}],
  [onINP, { reportAllChanges: true }],
  [onCLS, { reportAllChanges: true }],
  [onFCP, {}],
  [onTTFB, {}],
];
for (const [observe, options] of vitalObservers) {
  try {
    observe(recordVital, options);
  } catch {
    // Older browsers may not support every vital.
  }
}

// 5b. Resource timing: the "Slowest Resources" panel reads resourceLoad spans
// (and enriched resourceFetch) with resource.* attributes.
try {
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.entryType !== 'resource') continue;
      // Don't let the RUM exporter observe its own export request.
      if (entry.name === COLLECTOR_URL) continue;
      // Some cross-origin entries report a negative duration; clamp them.
      const duration = Math.max(0, entry.duration || 0);
      const start = performance.timeOrigin + entry.startTime;
      const span = tracer.startSpan('resourceLoad', {
        startTime: start,
        attributes: {
          'resource.url': entry.name,
          'resource.type': entry.initiatorType || 'other',
          'resource.duration': duration,
          'resource.size': entry.transferSize || entry.decodedBodySize || 0,
          'http.url': entry.name,
          'http.response_content_length': entry.decodedBodySize || 0,
          page: window.location.pathname,
        },
      });
      span.end(start + duration);
    }
  }).observe({ type: 'resource', buffered: true });
} catch {
  // PerformanceObserver/resource timing unavailable.
}

// 6. JavaScript errors, unhandled rejections and failed resource loads.
function recordError(error) {
  const span = tracer.startSpan('js.runtime.error', {
    attributes: {
      page: window.location.pathname,
      'error.category': 'javascript',
      'error.handled': false,
    },
  });
  span.recordException(error instanceof Error ? error : String(error));
  span.setStatus({ code: SpanStatusCode.ERROR });
  span.end();
}

window.addEventListener(
  'error',
  (event) => {
    if (event instanceof ErrorEvent) {
      recordError(event.error ?? event.message);
    } else if (event.target instanceof Element) {
      // An image/script/stylesheet/media file that failed to load. Resource
      // errors don't bubble, hence the capture phase below.
      const el = event.target;
      tracer
        .startSpan('resource.load.error', {
          attributes: { 'url.full': el.currentSrc || el.src || el.href || '' },
        })
        .end();
    }
  },
  true,
);

window.addEventListener('unhandledrejection', (event) => recordError(event.reason));

// zone.js handles rejections of its own promises without firing
// 'unhandledrejection', so record the ones it reports too.
try {
  if (window.Zone) {
    const key = Zone.__symbol__('unhandledPromiseRejectionHandler');
    const previous = Zone[key];
    Zone[key] = function (error) {
      recordError(error?.promise ? error.rejection : error);
      return previous?.call(this, error);
    };
  }
} catch {
  // Zone not available — the standard listeners still cover most cases.
}

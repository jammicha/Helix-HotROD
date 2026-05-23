// src/otel.js
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { Resource } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { trace, context, SpanKind, SpanStatusCode, propagation } from '@opentelemetry/api';
import { LoggerProvider, BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { logs } from '@opentelemetry/api-logs';
import { ulid } from 'ulid';

const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || 'traffic-generator';
const SERVICE_VERSION = '0.1.0';

export function startOtel() {
  const sdk = new NodeSDK({
    resource: new Resource({
      [ATTR_SERVICE_NAME]: SERVICE_NAME,
      [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
      'deployment.environment': 'local',
    }),
    traceExporter: new OTLPTraceExporter({
      url: `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318'}/v1/traces`,
    }),
    instrumentations: [getNodeAutoInstrumentations({
      // we don't need filesystem spans cluttering everything
      '@opentelemetry/instrumentation-fs': { enabled: false },
    })],
  });
  sdk.start();

  // Init logs pipeline (separate from trace SDK)
  const resource = new Resource({
    [ATTR_SERVICE_NAME]: SERVICE_NAME,
    [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
    'deployment.environment': 'local',
  });
  const loggerProvider = new LoggerProvider({ resource });
  loggerProvider.addLogRecordProcessor(new BatchLogRecordProcessor(new OTLPLogExporter({
    url: `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318'}/v1/logs`,
  })));
  logs.setGlobalLoggerProvider(loggerProvider);

  return sdk;
}

const tracer = trace.getTracer('traffic-generator');

export function mintRunId() {
  return ulid();
}

/**
 * Open a scenario root span. Caller MUST call .end() when the run completes.
 */
export function startScenarioRoot(scenarioId, { mode, runId, params }) {
  const span = tracer.startSpan(`scenario.${scenarioId}`, {
    kind: SpanKind.INTERNAL,
    attributes: {
      'scenario.id': scenarioId,
      'scenario.mode': mode,
      'scenario.run_id': runId,
      ...flattenParams(params),
    },
  });
  return span;
}

/**
 * Run `fn(iterSpan)` inside an `scenario.iteration` child of `rootSpan`.
 * `fn` receives the iteration span as its first argument so callers can addEvent.
 * Sets traceparent context for outbound HTTP propagation.
 * Optionally sets baggage entries that propagate via W3C baggage header.
 */
export async function withIteration(rootSpan, { iteration, targetCustomerId, baggageEntries }, fn) {
  const ctx = trace.setSpan(context.active(), rootSpan);
  const child = tracer.startSpan('scenario.iteration', {
    kind: SpanKind.INTERNAL,
    attributes: {
      'scenario.iteration': iteration,
      'scenario.target_customer_id': targetCustomerId,
    },
  }, ctx);
  let childCtx = trace.setSpan(ctx, child);
  if (baggageEntries && Object.keys(baggageEntries).length > 0) {
    const bagInput = {};
    for (const [k, v] of Object.entries(baggageEntries)) {
      bagInput[k] = { value: String(v) };
    }
    const baggage = propagation.createBaggage(bagInput);
    childCtx = propagation.setBaggage(childCtx, baggage);
  }
  try {
    const result = await context.with(childCtx, fn, undefined, child);
    return result;
  } catch (err) {
    child.recordException(err);
    child.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
    throw err;
  } finally {
    child.end();
  }
}

export function recordRefusedSafetyCap(rootSpan) {
  rootSpan.addEvent('request.refused_safety_cap');
}

export function endScenarioRoot(rootSpan, reason = 'completed') {
  rootSpan.addEvent(`scenario.${reason}`);
  rootSpan.end();
}

function flattenParams(params = {}) {
  const out = {};
  for (const [k, v] of Object.entries(params)) {
    if (v == null) continue;
    out[`scenario.params.${k}`] = typeof v === 'object' ? JSON.stringify(v) : v;
  }
  return out;
}

export { trace as _trace, context as _context }; // exposed for tests if needed

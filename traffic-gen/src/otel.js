// src/otel.js
import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { trace, context, SpanKind, SpanStatusCode, propagation, ROOT_CONTEXT } from '@opentelemetry/api';
import { LoggerProvider, BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { logs } from '@opentelemetry/api-logs';
import { ulid } from 'ulid';

const SERVICE_NAME = process.env.OTEL_SERVICE_NAME || 'traffic-generator';
const SERVICE_VERSION = '0.1.0';
const SERVICE_NAMESPACE = process.env.OTEL_SERVICE_NAMESPACE || 'hotrod';
const DEPLOYMENT_ENV = process.env.OTEL_DEPLOYMENT_ENVIRONMENT || 'local';

function buildResource() {
  return resourceFromAttributes({
    [ATTR_SERVICE_NAME]: SERVICE_NAME,
    [ATTR_SERVICE_VERSION]: SERVICE_VERSION,
    // OTel-standard namespace for logical service grouping in AIOps / Jaeger / etc.
    'service.namespace': SERVICE_NAMESPACE,
    // k8s-style namespace too, in case downstream consumers key on it
    'k8s.namespace.name': SERVICE_NAMESPACE,
    'deployment.environment': DEPLOYMENT_ENV,
  });
}

export function startOtel() {
  const sdk = new NodeSDK({
    resource: buildResource(),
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
  const loggerProvider = new LoggerProvider({
    resource: buildResource(),
    processors: [new BatchLogRecordProcessor({
      exporter: new OTLPLogExporter({
        url: `${process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4318'}/v1/logs`,
      }),
    })],
  });
  logs.setGlobalLoggerProvider(loggerProvider);

  return sdk;
}

const tracer = trace.getTracer('traffic-generator');

export function mintRunId() {
  return ulid();
}

/**
 * Run `fn(iterSpan)` as a brand-new ROOT trace (one trace per iteration).
 * Each call gets its own trace_id — hotrod spans become children via W3C
 * traceparent propagation. Scenario context lives as attributes on the
 * iteration root (scenario.id, scenario.run_id, scenario.mode) so AIOps
 * can filter / group iterations of the same run.
 *
 * Sets baggage entries that propagate via W3C baggage header for any
 * downstream consumer that promotes baggage to attributes.
 */
export async function withIteration({ iteration, targetCustomerId, baggageEntries, scenarioAttributes, scenarioId, delay, errorRate }, fn) {
  // ROOT_CONTEXT has no parent span → the iteration becomes a root span
  // (and thus its own trace).
  const spanName = scenarioId ? `scenario.${scenarioId}` : 'scenario.iteration';
  const iterSpan = tracer.startSpan(spanName, {
    kind: SpanKind.INTERNAL,
    attributes: {
      'scenario.iteration': iteration,
      'scenario.target_customer_id': targetCustomerId,
      ...(scenarioAttributes || {}),
    },
  }, ROOT_CONTEXT);

  let iterCtx = trace.setSpan(ROOT_CONTEXT, iterSpan);
  if (baggageEntries && Object.keys(baggageEntries).length > 0) {
    const bagInput = {};
    for (const [k, v] of Object.entries(baggageEntries)) {
      bagInput[k] = { value: String(v) };
    }
    const baggage = propagation.createBaggage(bagInput);
    iterCtx = propagation.setBaggage(iterCtx, baggage);
  }
  try {
    // Inject synthetic chaos delay inside the trace
    if (delay && Number(delay) > 0) {
      iterSpan.addEvent('chaos.inject_delay', { 'chaos.delay_ms': Number(delay) });
      await new Promise((resolve) => setTimeout(resolve, Number(delay)));
    }
    // Inject synthetic chaos error inside the trace
    if (errorRate && Math.random() * 100 < Number(errorRate)) {
      iterSpan.addEvent('chaos.inject_error', { 'chaos.error_rate': Number(errorRate) });
      const err = new Error(`Synthetic Chaos Error (rate: ${errorRate}%)`);
      // The JS SDK uses err.name for `exception.type`. A stable name keeps this
      // out of the generic "Error" bucket in an exceptions dashboard.
      err.name = 'SyntheticChaosError';
      throw err;
    }

    const result = await context.with(iterCtx, fn, undefined, iterSpan);
    return result;
  } catch (err) {
    iterSpan.recordException(err);
    iterSpan.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
    // Mirror the Go classification so dashboards can group traffic-generator
    // failures with hotrod failures using the same dimensions.
    iterSpan.setAttribute('error.category', err.name === 'SyntheticChaosError' ? 'chaos' : 'internal');
    iterSpan.setAttribute('error.handled', false);
    throw err;
  } finally {
    iterSpan.end();
  }
}

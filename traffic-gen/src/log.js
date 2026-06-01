// src/log.js
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import { trace } from '@opentelemetry/api';

const logger = logs.getLogger('traffic-generator');

const SEVERITY_NAMES = {
  9: 'INFO',
  13: 'WARN',
  17: 'ERROR',
};

const LOG_LEVEL = (process.env.LOG_LEVEL || 'info').toUpperCase();

let infoCounter = 0;

function emit(severity, body, attributes = {}) {
  const activeSpan = trace.getActiveSpan();
  const spanContext = activeSpan ? activeSpan.spanContext() : null;
  const traceId = spanContext ? spanContext.traceId : null;
  const traceSuffix = traceId ? ` [trace_id=${traceId}]` : '';

  const severityName = SEVERITY_NAMES[severity] || 'INFO';

  const shouldPrint = 
    LOG_LEVEL === 'DEBUG' ||
    (LOG_LEVEL === 'INFO' && (severityName === 'INFO' || severityName === 'WARN' || severityName === 'ERROR')) ||
    (LOG_LEVEL === 'WARN' && (severityName === 'WARN' || severityName === 'ERROR')) ||
    (LOG_LEVEL === 'ERROR' && severityName === 'ERROR');

  if (shouldPrint) {
    console.log(`[${severityName}] ${body}${traceSuffix}`);
  }

  if (severity < SeverityNumber.INFO) {
    return;
  }

  // Sample OTLP INFO logs to reduce database size, keeping scenario milestones 100%
  if (severity === SeverityNumber.INFO) {
    const bodyLower = (body || '').toLowerCase();
    const isScenarioMilestone = bodyLower.includes('scenario.') &&
      (bodyLower.includes('started') || bodyLower.includes('stopped') || bodyLower.includes('completed'));
    
    if (!isScenarioMilestone) {
      infoCounter++;
      if (infoCounter % 10 !== 0) {
        return;
      }
    }
  }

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

// src/log.js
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

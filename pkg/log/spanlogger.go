// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package log

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	otellog "go.opentelemetry.io/otel/log"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

const instrumentationScope = "github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"

type spanLogger struct {
	logger     *zap.Logger
	span       trace.Span
	spanFields []zapcore.Field
	provider   otellog.LoggerProvider
}

func (sl spanLogger) Debug(msg string, fields ...zapcore.Field) {
	sl.logToSpan("debug", msg, fields...)
	sl.logger.Debug(msg, append(sl.spanFields, fields...)...)
}

func (sl spanLogger) Info(msg string, fields ...zapcore.Field) {
	sl.logToSpan("info", msg, fields...)
	sl.logger.Info(msg, append(sl.spanFields, fields...)...)
}

func (sl spanLogger) Warn(msg string, fields ...zapcore.Field) {
	sl.logToSpan("warn", msg, fields...)
	sl.logger.Warn(msg, append(sl.spanFields, fields...)...)
}

func (sl spanLogger) Error(msg string, fields ...zapcore.Field) {
	sl.logToSpan("error", msg, fields...)
	sl.logger.Error(msg, append(sl.spanFields, fields...)...)
}

func (sl spanLogger) Fatal(msg string, fields ...zapcore.Field) {
	sl.logToSpan("fatal", msg, fields...)
	sl.span.SetStatus(codes.Error, msg)
	sl.logger.Fatal(msg, append(sl.spanFields, fields...)...)
}

// With creates a child logger, and optionally adds some context fields to that logger.
func (sl spanLogger) With(fields ...zapcore.Field) Logger {
	return spanLogger{logger: sl.logger.With(fields...), span: sl.span, spanFields: sl.spanFields, provider: sl.provider}
}

func (sl spanLogger) logToSpan(level, msg string, fields ...zapcore.Field) {
	sev, sevNum := otelSeverity(level)
	attrs := append(
		logFieldsToOTelAttrs(fields),
		attribute.String("level", level),
		attribute.String("log.severity", sev),
		attribute.Int("log.severity_number", sevNum),
	)
	sl.span.AddEvent(
		msg,
		trace.WithAttributes(attrs...),
	)

	// Carry the span in the context so the OTel logs SDK records trace_id /
	// span_id, letting a backend pivot from this log straight to the trace.
	ctx := trace.ContextWithSpan(context.Background(), sl.span)
	exportLogRecord(ctx, sl.provider, level, msg, attrs)
}

// otelSeverity maps a zap level string to the OTel log data model severity text and number.
// https://opentelemetry.io/docs/specs/otel/logs/data-model/#field-severitynumber
func otelSeverity(level string) (string, int) {
	switch level {
	case "debug":
		return "DEBUG", 5
	case "info":
		return "INFO", 9
	case "warn":
		return "WARN", 13
	case "error":
		return "ERROR", 17
	case "fatal":
		return "FATAL", 21
	default:
		return "TRACE", 1
	}
}

// exportLogRecord emits a log record through the OpenTelemetry logs SDK.
func exportLogRecord(ctx context.Context, provider otellog.LoggerProvider, level, msg string, attrs []attribute.KeyValue) {
	if provider == nil || shouldSkipLogExport(level, msg) {
		return
	}

	sev, sevNum := otelSeverity(level)

	var record otellog.Record
	now := time.Now()
	record.SetTimestamp(now)
	record.SetObservedTimestamp(now)
	record.SetSeverityText(sev)
	record.SetSeverity(otellog.Severity(sevNum))
	record.SetBody(otellog.StringValue(msg))

	kvAttrs := make([]otellog.KeyValue, 0, len(attrs))
	for _, attr := range attrs {
		kvAttrs = append(kvAttrs, otellog.KeyValueFromAttribute(attr))
	}
	record.AddAttributes(kvAttrs...)

	provider.Logger(instrumentationScope).Emit(ctx, record)
}

var infoDebugCounter uint64

// shouldSkipLogExport suppresses extremely verbose messages and samples the
// remaining debug/info records at 10%, keeping startup milestones at 100%.
func shouldSkipLogExport(level, msg string) bool {
	if level != "debug" && level != "info" {
		return false
	}

	msgLower := strings.ToLower(msg)
	// Exclude extremely verbose, redundant details entirely.
	if strings.Contains(msgLower, "profile from cache") ||
		strings.Contains(msgLower, "cache hit") ||
		strings.Contains(msgLower, "got driver's id") ||
		strings.Contains(msgLower, "database session") ||
		strings.Contains(msgLower, "connection mutex acquired") ||
		strings.Contains(msgLower, "query execution finished") ||
		strings.Contains(msgLower, "http request received") ||
		strings.Contains(msgLower, "raw http headers") ||
		strings.Contains(msgLower, "parsed otel baggage") ||
		strings.Contains(msgLower, "route calculation") ||
		strings.Contains(msgLower, "waiting for lock behind") ||
		strings.Contains(msgLower, "acquired lock;") {
		return true
	}

	// Keep startup milestones (100% rate) but sample everything else.
	if !strings.Contains(msgLower, "starting") &&
		!strings.Contains(msgLower, "fix:") &&
		!strings.Contains(msgLower, "overriding") &&
		!strings.Contains(msgLower, "changing") {
		if atomic.AddUint64(&infoDebugCounter, 1)%10 != 0 {
			return true
		}
	}
	return false
}

func logFieldsToOTelAttrs(fields []zapcore.Field) []attribute.KeyValue {
	encoder := &bridgeFieldEncoder{}
	for _, field := range fields {
		field.AddTo(encoder)
	}
	return encoder.pairs
}

type bridgeFieldEncoder struct {
	pairs []attribute.KeyValue
}

func (e *bridgeFieldEncoder) AddArray(key string, marshaler zapcore.ArrayMarshaler) error {
	e.pairs = append(e.pairs, attribute.String(key, fmt.Sprint(marshaler)))
	return nil
}

func (e *bridgeFieldEncoder) AddObject(key string, marshaler zapcore.ObjectMarshaler) error {
	e.pairs = append(e.pairs, attribute.String(key, fmt.Sprint(marshaler)))
	return nil
}

func (e *bridgeFieldEncoder) AddBinary(key string, value []byte) {
	e.pairs = append(e.pairs, attribute.String(key, string(value)))
}

func (e *bridgeFieldEncoder) AddByteString(key string, value []byte) {
	e.pairs = append(e.pairs, attribute.String(key, string(value)))
}

func (e *bridgeFieldEncoder) AddBool(key string, value bool) {
	e.pairs = append(e.pairs, attribute.Bool(key, value))
}

func (e *bridgeFieldEncoder) AddComplex128(key string, value complex128) {
	e.pairs = append(e.pairs, attribute.String(key, fmt.Sprint(value)))
}

func (e *bridgeFieldEncoder) AddComplex64(key string, value complex64) {
	e.pairs = append(e.pairs, attribute.String(key, fmt.Sprint(value)))
}

func (e *bridgeFieldEncoder) AddDuration(key string, value time.Duration) {
	e.pairs = append(e.pairs, attribute.String(key, value.String()))
}

func (e *bridgeFieldEncoder) AddFloat64(key string, value float64) {
	e.pairs = append(e.pairs, attribute.Float64(key, value))
}

func (e *bridgeFieldEncoder) AddFloat32(key string, value float32) {
	e.pairs = append(e.pairs, attribute.Float64(key, float64(value)))
}

func (e *bridgeFieldEncoder) AddInt(key string, value int) {
	e.pairs = append(e.pairs, attribute.Int(key, value))
}

func (e *bridgeFieldEncoder) AddInt64(key string, value int64) {
	e.pairs = append(e.pairs, attribute.Int64(key, value))
}

func (e *bridgeFieldEncoder) AddInt32(key string, value int32) {
	e.pairs = append(e.pairs, attribute.Int64(key, int64(value)))
}

func (e *bridgeFieldEncoder) AddInt16(key string, value int16) {
	e.pairs = append(e.pairs, attribute.Int64(key, int64(value)))
}

func (e *bridgeFieldEncoder) AddInt8(key string, value int8) {
	e.pairs = append(e.pairs, attribute.Int64(key, int64(value)))
}

func (e *bridgeFieldEncoder) AddString(key, value string) {
	e.pairs = append(e.pairs, attribute.String(key, value))
}

func (e *bridgeFieldEncoder) AddTime(key string, value time.Time) {
	e.pairs = append(e.pairs, attribute.String(key, value.String()))
}

func (e *bridgeFieldEncoder) AddUint(key string, value uint) {
	e.pairs = append(e.pairs, attribute.String(key, strconv.FormatUint(uint64(value), 10)))
}

func (e *bridgeFieldEncoder) AddUint64(key string, value uint64) {
	e.pairs = append(e.pairs, attribute.String(key, strconv.FormatUint(value, 10)))
}

func (e *bridgeFieldEncoder) AddUint32(key string, value uint32) {
	e.pairs = append(e.pairs, attribute.Int64(key, int64(value)))
}

func (e *bridgeFieldEncoder) AddUint16(key string, value uint16) {
	e.pairs = append(e.pairs, attribute.Int64(key, int64(value)))
}

func (e *bridgeFieldEncoder) AddUint8(key string, value uint8) {
	e.pairs = append(e.pairs, attribute.Int64(key, int64(value)))
}

func (e *bridgeFieldEncoder) AddUintptr(key string, value uintptr) {
	e.pairs = append(e.pairs, attribute.String(key, fmt.Sprint(value)))
}

func (*bridgeFieldEncoder) AddReflected(string /* key */, any /* value */) error { return nil }
func (*bridgeFieldEncoder) OpenNamespace(string /* key */)                       {}

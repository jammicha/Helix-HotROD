// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package log

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

type spanLogger struct {
	logger      *zap.Logger
	span        trace.Span
	spanFields  []zapcore.Field
	serviceName string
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
	return spanLogger{logger: sl.logger.With(fields...), span: sl.span, spanFields: sl.spanFields, serviceName: sl.serviceName}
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

	var traceID, spanID string
	if sl.span != nil && sl.span.SpanContext().IsValid() {
		sc := sl.span.SpanContext()
		traceID = sc.TraceID().String()
		spanID = sc.SpanID().String()
	}
	exportLogRecord(level, msg, traceID, spanID, sl.serviceName, attrs)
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

// --- Standard OTLP Log Exporting ---

type OTLPLogRequest struct {
	ResourceLogs []ResourceLog `json:"resourceLogs"`
}

type ResourceLog struct {
	Resource Resource     `json:"resource"`
	ScopeLogs []ScopeLog  `json:"scopeLogs"`
}

type Resource struct {
	Attributes []KeyValue `json:"attributes"`
}

type KeyValue struct {
	Key   string `json:"key"`
	Value Value  `json:"value"`
}

type Value struct {
	StringValue *string  `json:"stringValue,omitempty"`
	IntValue    *int64   `json:"intValue,omitempty"`
	DoubleValue *float64 `json:"doubleValue,omitempty"`
	BoolValue   *bool    `json:"boolValue,omitempty"`
}

type ScopeLog struct {
	Scope      Scope       `json:"scope"`
	LogRecords []LogRecord `json:"logRecords"`
}

type Scope struct {
	Name string `json:"name"`
}

type LogRecord struct {
	TimeUnixNano         string     `json:"timeUnixNano"`
	ObservedTimeUnixNano string     `json:"observedTimeUnixNano"`
	SeverityText         string     `json:"severityText"`
	SeverityNumber       int        `json:"severityNumber"`
	Body                 Value      `json:"body"`
	Attributes           []KeyValue `json:"attributes,omitempty"`
	TraceID              string     `json:"traceId,omitempty"`
	SpanID               string     `json:"spanId,omitempty"`
}

var (
	otlpLogsURL      string
	otlpHTTPClient   = &http.Client{Timeout: 2 * time.Second}
	infoDebugCounter uint64
)

func init() {
	endpoint := os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT")
	if endpoint == "" {
		endpoint = "http://otel-collector:4318"
	}
	// Strip trailing slash if present
	if len(endpoint) > 0 && endpoint[len(endpoint)-1] == '/' {
		endpoint = endpoint[:len(endpoint)-1]
	}
	// Append standard OTLP/HTTP logs path
	if !strings.HasSuffix(endpoint, "/v1/logs") {
		otlpLogsURL = endpoint + "/v1/logs"
	} else {
		otlpLogsURL = endpoint
	}
}

func exportLogRecord(level, msg string, traceID, spanID string, serviceName string, attrs []attribute.KeyValue) {
	if level == "debug" || level == "info" {
		msgLower := strings.ToLower(msg)
		// Exclude extremely verbose, redundant details entirely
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
			return
		}

		// Keep startup milestones (100% rate) but sample all other debug/info logs at 10% rate
		if !strings.Contains(msgLower, "starting") &&
			!strings.Contains(msgLower, "fix:") &&
			!strings.Contains(msgLower, "overriding") &&
			!strings.Contains(msgLower, "changing") {
			count := atomic.AddUint64(&infoDebugCounter, 1)
			if count%10 != 0 {
				return
			}
		}
	}
	if serviceName == "" {
		serviceName = "hotrod"
	}

	now := time.Now()
	timeStr := strconv.FormatInt(now.UnixNano(), 10)

	sev, sevNum := otelSeverity(level)

	// Convert attributes
	otlpAttrs := make([]KeyValue, 0, len(attrs))
	for _, attr := range attrs {
		var val Value
		switch attr.Value.Type() {
		case attribute.STRING:
			s := attr.Value.AsString()
			val.StringValue = &s
		case attribute.INT64:
			i := attr.Value.AsInt64()
			val.IntValue = &i
		case attribute.FLOAT64:
			f := attr.Value.AsFloat64()
			val.DoubleValue = &f
		case attribute.BOOL:
			b := attr.Value.AsBool()
			val.BoolValue = &b
		default:
			s := attr.Value.Emit()
			val.StringValue = &s
		}
		otlpAttrs = append(otlpAttrs, KeyValue{
			Key:   string(attr.Key),
			Value: val,
		})
	}

	bodyStr := msg
	record := LogRecord{
		TimeUnixNano:         timeStr,
		ObservedTimeUnixNano: timeStr,
		SeverityText:         sev,
		SeverityNumber:       sevNum,
		Body:                 Value{StringValue: &bodyStr},
		Attributes:           otlpAttrs,
		TraceID:              traceID,
		SpanID:               spanID,
	}

	// Prepare Resource attributes
	ns := "hotrod"
	env := "production"
	ver := "1.0.0"
	resAttrs := []KeyValue{
		{Key: "service.name", Value: Value{StringValue: &serviceName}},
		{Key: "service.namespace", Value: Value{StringValue: &ns}},
		{Key: "deployment.environment", Value: Value{StringValue: &env}},
		{Key: "service.version", Value: Value{StringValue: &ver}},
	}

	req := OTLPLogRequest{
		ResourceLogs: []ResourceLog{
			{
				Resource: Resource{Attributes: resAttrs},
				ScopeLogs: []ScopeLog{
					{
						Scope:      Scope{Name: "hotrod-logger"},
						LogRecords: []LogRecord{record},
					},
				},
			},
		},
	}

	payload, err := json.Marshal(req)
	if err != nil {
		return
	}

	go func() {
		resp, err := otlpHTTPClient.Post(otlpLogsURL, "application/json", bytes.NewReader(payload))
		if err != nil {
			return
		}
		defer resp.Body.Close()
	}()
}

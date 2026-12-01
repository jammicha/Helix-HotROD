// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package log

import (
	"context"

	otellog "go.opentelemetry.io/otel/log"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

// Logger is a simplified abstraction of the zap.Logger
type Logger interface {
	Debug(msg string, fields ...zapcore.Field)
	Info(msg string, fields ...zapcore.Field)
	Warn(msg string, fields ...zapcore.Field)
	Error(msg string, fields ...zapcore.Field)
	Fatal(msg string, fields ...zapcore.Field)
	With(fields ...zapcore.Field) Logger
}

// wrapper delegates all calls to the underlying zap.Logger
type wrapper struct {
	logger   *zap.Logger
	provider otellog.LoggerProvider
}

// Debug logs a debug msg with fields
func (l wrapper) Debug(msg string, fields ...zapcore.Field) {
	l.logger.Debug(msg, fields...)
	exportLogRecord(context.Background(), l.provider, "debug", msg, logFieldsToOTelAttrs(fields))
}

// Info logs an info msg with fields
func (l wrapper) Info(msg string, fields ...zapcore.Field) {
	l.logger.Info(msg, fields...)
	exportLogRecord(context.Background(), l.provider, "info", msg, logFieldsToOTelAttrs(fields))
}

// Warn logs a warn msg with fields
func (l wrapper) Warn(msg string, fields ...zapcore.Field) {
	l.logger.Warn(msg, fields...)
	exportLogRecord(context.Background(), l.provider, "warn", msg, logFieldsToOTelAttrs(fields))
}

// Error logs an error msg with fields
func (l wrapper) Error(msg string, fields ...zapcore.Field) {
	l.logger.Error(msg, fields...)
	exportLogRecord(context.Background(), l.provider, "error", msg, logFieldsToOTelAttrs(fields))
}

// Fatal logs a fatal error msg with fields
func (l wrapper) Fatal(msg string, fields ...zapcore.Field) {
	l.logger.Fatal(msg, fields...)
	exportLogRecord(context.Background(), l.provider, "fatal", msg, logFieldsToOTelAttrs(fields))
}

// With creates a child logger, and optionally adds some context fields to that logger.
func (l wrapper) With(fields ...zapcore.Field) Logger {
	return wrapper{logger: l.logger.With(fields...), provider: l.provider}
}

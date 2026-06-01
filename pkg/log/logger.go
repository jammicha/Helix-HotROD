// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package log

import (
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
	logger      *zap.Logger
	serviceName string
}

// Debug logs a debug msg with fields
func (l wrapper) Debug(msg string, fields ...zapcore.Field) {
	l.logger.Debug(msg, fields...)
	exportLogRecord("debug", msg, "", "", l.serviceName, logFieldsToOTelAttrs(fields))
}

// Info logs an info msg with fields
func (l wrapper) Info(msg string, fields ...zapcore.Field) {
	l.logger.Info(msg, fields...)
	exportLogRecord("info", msg, "", "", l.serviceName, logFieldsToOTelAttrs(fields))
}

// Warn logs a warn msg with fields
func (l wrapper) Warn(msg string, fields ...zapcore.Field) {
	l.logger.Warn(msg, fields...)
	exportLogRecord("warn", msg, "", "", l.serviceName, logFieldsToOTelAttrs(fields))
}

// Error logs an error msg with fields
func (l wrapper) Error(msg string, fields ...zapcore.Field) {
	l.logger.Error(msg, fields...)
	exportLogRecord("error", msg, "", "", l.serviceName, logFieldsToOTelAttrs(fields))
}

// Fatal logs a fatal error msg with fields
func (l wrapper) Fatal(msg string, fields ...zapcore.Field) {
	l.logger.Fatal(msg, fields...)
	exportLogRecord("fatal", msg, "", "", l.serviceName, logFieldsToOTelAttrs(fields))
}

// With creates a child logger, and optionally adds some context fields to that logger.
func (l wrapper) With(fields ...zapcore.Field) Logger {
	return wrapper{logger: l.logger.With(fields...), serviceName: l.serviceName}
}

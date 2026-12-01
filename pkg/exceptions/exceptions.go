// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

// Package exceptions defines the typed errors used across the HotROD demo.
//
// The OTel Go SDK derives a span's `exception.type` from the Go type of the
// error (`reflect.TypeOf(err)`), so plain `errors.New(...)` values all collapse
// into `errors.errorString` and are indistinguishable in an exceptions
// dashboard. Defining one type per failure mode gives every exception a stable
// `exception.type`, and the attached Category/Handled values give dashboards a
// coarse `error.category` dimension without high cardinality.
package exceptions

import (
	"errors"
	"fmt"
	"strings"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"
)

// ExceptionTypeHeader carries the exception type across a process boundary.
// In-process Go types cannot survive an HTTP hop, so servers advertise the type
// and clients rebuild the matching typed error.
const ExceptionTypeHeader = "X-Hotrod-Exception-Type"

const (
	// CategoryAttribute tags an exception with its coarse bucket.
	CategoryAttribute = attribute.Key("error.category")
	// HandledAttribute reports whether the request still succeeded.
	HandledAttribute = attribute.Key("error.handled")
	// EscapedAttribute follows OTel's exception semantic conventions.
	EscapedAttribute = attribute.Key("exception.escaped")
	// TypeAttribute mirrors exception.type for readers that only see logs.
	TypeAttribute = attribute.Key("exception.type")
)

// Category is a low-cardinality bucket used to group exceptions in dashboards.
type Category string

// Categories used by the demo. Not every category is exercised by every
// scenario; they exist so the taxonomy is complete as failure modes are added.
const (
	NotFound    Category = "not_found"
	Unavailable Category = "unavailable"
	Timeout     Category = "timeout"
	Validation  Category = "validation"
	Contention  Category = "contention"
	Saturation  Category = "saturation"
	Internal    Category = "internal"
	Chaos       Category = "chaos"
)

// Exception is implemented by every typed demo error.
type Exception interface {
	error
	// Category groups this exception for dashboards.
	Category() Category
	// Handled reports whether the caller recovered (retried or fell back) and
	// the request still succeeded.
	Handled() bool
}

// Detail holds the message and optional cause shared by all exception types.
type Detail struct {
	Message string
	Cause   error
}

// Error implements error.
func (d Detail) Error() string {
	if d.Message != "" {
		return d.Message
	}
	if d.Cause != nil {
		return d.Cause.Error()
	}
	return ""
}

// Unwrap exposes the cause so errors.Is/errors.As can traverse it.
func (d Detail) Unwrap() error { return d.Cause }

// CustomerNotFoundError means the requested customer does not exist.
type CustomerNotFoundError struct{ Detail }

// Category implements Exception.
func (CustomerNotFoundError) Category() Category { return NotFound }

// Handled implements Exception. A 404 is a definitive client error.
func (CustomerNotFoundError) Handled() bool { return false }

// Is lets errors.Is(err, ErrCustomerNotFound) match any customer-not-found.
func (CustomerNotFoundError) Is(target error) bool {
	_, ok := target.(CustomerNotFoundError)
	return ok
}

// ErrCustomerNotFound is the sentinel value used with errors.Is.
var ErrCustomerNotFound = CustomerNotFoundError{Detail: Detail{Message: "invalid customer ID"}}

// NewCustomerNotFound creates a customer-not-found exception.
func NewCustomerNotFound(message string) error {
	return CustomerNotFoundError{Detail: Detail{Message: message}}
}

// DatabaseUnavailableError means the customer database cannot serve queries.
type DatabaseUnavailableError struct{ Detail }

// Category implements Exception.
func (DatabaseUnavailableError) Category() Category { return Unavailable }

// Handled implements Exception.
func (DatabaseUnavailableError) Handled() bool { return false }

// NewDatabaseUnavailable creates a database-unavailable exception.
func NewDatabaseUnavailable(message string) error {
	return DatabaseUnavailableError{Detail: Detail{Message: message}}
}

// RedisTimeoutError means a driver-profile read timed out.
type RedisTimeoutError struct{ Detail }

// Category implements Exception.
func (RedisTimeoutError) Category() Category { return Timeout }

// Handled implements Exception: the driver service retries the lookup and the
// request still succeeds, so this is a recovered error rather than a failure.
func (RedisTimeoutError) Handled() bool { return true }

// NewRedisTimeout creates a redis-timeout exception.
func NewRedisTimeout(message string) error {
	return RedisTimeoutError{Detail: Detail{Message: message}}
}

// NoRouteAvailableError means no driver could produce a usable route.
type NoRouteAvailableError struct{ Detail }

// Category implements Exception.
func (NoRouteAvailableError) Category() Category { return NotFound }

// Handled implements Exception.
func (NoRouteAvailableError) Handled() bool { return false }

// NewNoRouteAvailable creates a no-route-available exception.
func NewNoRouteAvailable(message string) error {
	return NoRouteAvailableError{Detail: Detail{Message: message}}
}

// DatabaseQueryTimeoutError means a customer query exceeded its deadline.
type DatabaseQueryTimeoutError struct{ Detail }

// Category implements Exception.
func (DatabaseQueryTimeoutError) Category() Category { return Timeout }

// Handled implements Exception.
func (DatabaseQueryTimeoutError) Handled() bool { return false }

// NewDatabaseQueryTimeout creates a query-timeout exception.
func NewDatabaseQueryTimeout(message string) error {
	return DatabaseQueryTimeoutError{Detail: Detail{Message: message}}
}

// LockAcquisitionTimeoutError means a lock or pooled connection could not be
// acquired before the caller's deadline.
type LockAcquisitionTimeoutError struct{ Detail }

// Category implements Exception.
func (LockAcquisitionTimeoutError) Category() Category { return Contention }

// Handled implements Exception.
func (LockAcquisitionTimeoutError) Handled() bool { return false }

// NewLockAcquisitionTimeout creates a lock-timeout exception.
func NewLockAcquisitionTimeout(message string) error {
	return LockAcquisitionTimeoutError{Detail: Detail{Message: message}}
}

// DriverProfileCorruptError means a driver record could not be decoded/used.
type DriverProfileCorruptError struct{ Detail }

// Category implements Exception.
func (DriverProfileCorruptError) Category() Category { return Internal }

// Handled implements Exception.
func (DriverProfileCorruptError) Handled() bool { return false }

// NewDriverProfileCorrupt creates a corrupt-driver-profile exception.
func NewDriverProfileCorrupt(message string) error {
	return DriverProfileCorruptError{Detail: Detail{Message: message}}
}

// NoDriversAvailableError means the driver service found no drivers nearby.
type NoDriversAvailableError struct{ Detail }

// Category implements Exception.
func (NoDriversAvailableError) Category() Category { return NotFound }

// Handled implements Exception.
func (NoDriversAvailableError) Handled() bool { return false }

// NewNoDriversAvailable creates a no-drivers-available exception.
func NewNoDriversAvailable(message string) error {
	return NoDriversAvailableError{Detail: Detail{Message: message}}
}

// WorkerPoolExhaustedError means the route fan-out pool had no free worker.
type WorkerPoolExhaustedError struct{ Detail }

// Category implements Exception.
func (WorkerPoolExhaustedError) Category() Category { return Saturation }

// Handled implements Exception.
func (WorkerPoolExhaustedError) Handled() bool { return false }

// NewWorkerPoolExhausted creates a worker-pool-exhausted exception.
func NewWorkerPoolExhausted(message string) error {
	return WorkerPoolExhaustedError{Detail: Detail{Message: message}}
}

// As returns the typed Exception inside err, traversing wrapped errors such as
// httperr.StatusError.
func As(err error) (Exception, bool) {
	var e Exception
	if errors.As(err, &e) {
		return e, true
	}
	return nil, false
}

// TypeName returns the short, stable name used for exception.type in metrics
// and log records (e.g. "CustomerNotFoundError"). Span events keep the SDK's
// fully-qualified type; the collector trims it to match.
func TypeName(err error) string {
	if err == nil {
		return ""
	}
	if e, ok := As(err); ok {
		return shortName(fmt.Sprintf("%T", e))
	}
	return shortName(fmt.Sprintf("%T", err))
}

func shortName(typeName string) string {
	if i := strings.LastIndex(typeName, "."); i >= 0 {
		typeName = typeName[i+1:]
	}
	return strings.TrimPrefix(typeName, "*")
}

// FromTypeName rebuilds a typed exception from its short type name, using the
// message supplied by the caller. Unknown names return nil so callers can fall
// back to a generic transport error.
func FromTypeName(name, message string) error {
	switch name {
	case "CustomerNotFoundError":
		return NewCustomerNotFound(message)
	case "DatabaseUnavailableError":
		return NewDatabaseUnavailable(message)
	case "RedisTimeoutError":
		return NewRedisTimeout(message)
	case "NoRouteAvailableError":
		return NewNoRouteAvailable(message)
	case "DatabaseQueryTimeoutError":
		return NewDatabaseQueryTimeout(message)
	case "LockAcquisitionTimeoutError":
		return NewLockAcquisitionTimeout(message)
	case "DriverProfileCorruptError":
		return NewDriverProfileCorrupt(message)
	case "NoDriversAvailableError":
		return NewNoDriversAvailable(message)
	case "WorkerPoolExhaustedError":
		return NewWorkerPoolExhausted(message)
	default:
		return nil
	}
}

// CategoryOfTypeName maps a short exception type name to a category. It is the
// fallback used when a span recorded an exception without the Record helper.
func CategoryOfTypeName(name string) Category {
	switch name {
	case "CustomerNotFoundError":
		return NotFound
	case "DatabaseUnavailableError":
		return Unavailable
	case "RedisTimeoutError":
		return Timeout
	case "NoRouteAvailableError", "NoDriversAvailableError":
		return NotFound
	case "DatabaseQueryTimeoutError":
		return Timeout
	case "LockAcquisitionTimeoutError":
		return Contention
	case "DriverProfileCorruptError":
		return Internal
	case "WorkerPoolExhaustedError":
		return Saturation
	case "SyntheticChaosError":
		return Chaos
	default:
		return Internal
	}
}

// CategoryOf returns the category of err, defaulting to Internal.
func CategoryOf(err error) Category {
	if e, ok := As(err); ok {
		return e.Category()
	}
	return Internal
}

// HandledOf reports whether err was recovered, defaulting to false.
func HandledOf(err error) bool {
	if e, ok := As(err); ok {
		return e.Handled()
	}
	return false
}

// LogFields returns zap fields carrying the exception classification, so log
// records are queryable by the same dimensions as spans and metrics. Any extra
// fields are preserved ahead of the exception fields.
func LogFields(err error, extra ...zapcore.Field) []zapcore.Field {
	fields := make([]zapcore.Field, 0, len(extra)+4)
	fields = append(fields, extra...)
	return append(fields,
		zap.Error(err),
		zap.String(string(TypeAttribute), TypeName(err)),
		zap.String(string(CategoryAttribute), string(CategoryOf(err))),
		zap.Bool(string(HandledAttribute), HandledOf(err)),
	)
}

// Record marks span as failed and records err using OTel exception semantics.
// Typed errors keep their own type (so exception.type is meaningful), and the
// error.category / error.handled attributes are attached to the exception event
// for the excmetrics span processor and for backend queries.
func Record(span trace.Span, err error) {
	if span == nil || err == nil {
		return
	}

	recorded := err
	attrs := []attribute.KeyValue{}
	if e, ok := As(err); ok {
		// Record the domain error, not the transport wrapper, so the exception
		// type is the same in every service that observes it.
		recorded = e
		attrs = append(attrs,
			attribute.String(string(CategoryAttribute), string(e.Category())),
			attribute.Bool(string(HandledAttribute), e.Handled()),
			attribute.Bool(string(EscapedAttribute), !e.Handled()),
		)
	} else {
		attrs = append(attrs,
			attribute.String(string(CategoryAttribute), string(Internal)),
			attribute.Bool(string(HandledAttribute), false),
			attribute.Bool(string(EscapedAttribute), true),
		)
	}

	span.RecordError(
		recorded,
		trace.WithAttributes(attrs...),
		trace.WithStackTrace(true),
	)
	span.SetStatus(codes.Error, recorded.Error())
}

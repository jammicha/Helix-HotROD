// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package exceptions

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
)

// wrappedError stands in for a transport wrapper such as httperr.StatusError.
type wrappedError struct{ err error }

func (w wrappedError) Error() string { return w.err.Error() }
func (w wrappedError) Unwrap() error { return w.err }

func TestTypeName(t *testing.T) {
	tests := []struct {
		name string
		err  error
		want string
	}{
		{name: "typed", err: NewCustomerNotFound("nope"), want: "CustomerNotFoundError"},
		{name: "redis", err: NewRedisTimeout("slow"), want: "RedisTimeoutError"},
		{name: "generic", err: errors.New("boom"), want: "errorString"},
		{name: "nil", err: nil, want: ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, TypeName(tc.err))
		})
	}
}

func TestClassificationTraversesWrappers(t *testing.T) {
	wrapped := wrappedError{err: NewCustomerNotFound("no such customer")}

	assert.Equal(t, "CustomerNotFoundError", TypeName(wrapped))
	assert.Equal(t, NotFound, CategoryOf(wrapped))
	assert.False(t, HandledOf(wrapped))

	_, ok := As(wrapped)
	assert.True(t, ok, "errors.As should find the domain error inside a StatusError")
}

func TestHandledOnlyForRecoveredErrors(t *testing.T) {
	assert.True(t, HandledOf(NewRedisTimeout("slow")), "driver retries recover redis timeouts")
	assert.False(t, HandledOf(NewCustomerNotFound("nope")))
	assert.False(t, HandledOf(NewDatabaseUnavailable("down")))
	assert.False(t, HandledOf(NewNoRouteAvailable("none")))
	assert.False(t, HandledOf(NewDatabaseQueryTimeout("query deadline")))
	assert.False(t, HandledOf(NewLockAcquisitionTimeout("lock deadline")))
	assert.False(t, HandledOf(NewDriverProfileCorrupt("bad location")))
	assert.False(t, HandledOf(NewNoDriversAvailable("no supply")))
	assert.False(t, HandledOf(NewWorkerPoolExhausted("pool full")))
	assert.False(t, HandledOf(errors.New("unclassified")))
}

func TestErrorsIsMatchesSentinel(t *testing.T) {
	assert.True(t, errors.Is(NewCustomerNotFound("anything"), ErrCustomerNotFound))
	assert.True(t, errors.Is(wrappedError{err: ErrCustomerNotFound}, ErrCustomerNotFound))
	assert.False(t, errors.Is(NewRedisTimeout("slow"), ErrCustomerNotFound))
}

func TestCategoryOfTypeNameFallback(t *testing.T) {
	assert.Equal(t, Timeout, CategoryOfTypeName("RedisTimeoutError"))
	assert.Equal(t, Unavailable, CategoryOfTypeName("DatabaseUnavailableError"))
	assert.Equal(t, Chaos, CategoryOfTypeName("SyntheticChaosError"))
	assert.Equal(t, Internal, CategoryOfTypeName("errorString"))
}

func TestFromTypeNameRoundTrip(t *testing.T) {
	for _, err := range []error{
		NewCustomerNotFound("nope"),
		NewDatabaseUnavailable("down"),
		NewRedisTimeout("slow"),
		NewNoRouteAvailable("none"),
		NewDatabaseQueryTimeout("query deadline"),
		NewLockAcquisitionTimeout("lock deadline"),
		NewDriverProfileCorrupt("bad location"),
		NewNoDriversAvailable("no supply"),
		NewWorkerPoolExhausted("pool full"),
	} {
		rebuilt := FromTypeName(TypeName(err), err.Error())
		require.NotNil(t, rebuilt, "type %s should round-trip", TypeName(err))
		assert.Equal(t, TypeName(err), TypeName(rebuilt))
		assert.Equal(t, CategoryOf(err), CategoryOf(rebuilt))
		assert.Equal(t, HandledOf(err), HandledOf(rebuilt))
	}

	assert.Nil(t, FromTypeName("UnknownError", "x"))
}

func TestLogFieldsCarryClassification(t *testing.T) {
	fields := LogFields(NewCustomerNotFound("nope"))
	require.Len(t, fields, 4)

	byKey := map[string]any{}
	for _, f := range fields {
		byKey[f.Key] = f
	}
	assert.Contains(t, byKey, string(TypeAttribute))
	assert.Contains(t, byKey, string(CategoryAttribute))
	assert.Contains(t, byKey, string(HandledAttribute))
	assert.Contains(t, byKey, "error")
}

func recordException(t *testing.T, err error) sdktrace.ReadOnlySpan {
	t.Helper()

	sr := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(sr))
	t.Cleanup(func() { require.NoError(t, tp.Shutdown(context.Background())) })

	_, span := tp.Tracer("test").Start(context.Background(), "Lookup Customer Profile")
	Record(span, err)
	span.End()

	spans := sr.Ended()
	require.Len(t, spans, 1)
	return spans[0]
}

func TestRecordMarksSpanAndEmitsExceptionEvent(t *testing.T) {
	sp := recordException(t, NewCustomerNotFound("no such customer"))

	assert.Equal(t, codes.Error, sp.Status().Code)
	require.Len(t, sp.Events(), 1)
	assert.Equal(t, "exception", sp.Events()[0].Name)

	attrs := attribute.NewSet(sp.Events()[0].Attributes...)
	assertAttribute(t, attrs, "exception.message", "no such customer")
	assertAttribute(t, attrs, string(CategoryAttribute), string(NotFound))
	assertAttribute(t, attrs, string(EscapedAttribute), true)

	v, ok := attrs.Value(HandledAttribute)
	require.True(t, ok)
	assert.False(t, v.AsBool())

	// The event is recorded from the concrete Go type, not the wrapper.
	typeAttr, ok := attrs.Value("exception.type")
	require.True(t, ok)
	assert.Contains(t, typeAttr.AsString(), "CustomerNotFoundError")
}

func TestRecordMarksHandledExceptionsAsNotEscaped(t *testing.T) {
	sp := recordException(t, NewRedisTimeout("redis timeout"))

	attrs := attribute.NewSet(sp.Events()[0].Attributes...)
	v, ok := attrs.Value(HandledAttribute)
	require.True(t, ok)
	assert.True(t, v.AsBool())

	escaped, ok := attrs.Value(EscapedAttribute)
	require.True(t, ok)
	assert.False(t, escaped.AsBool(), "a recovered error did not escape the span")
}

func TestRecordUnclassifiedErrorDefaultsToInternal(t *testing.T) {
	sp := recordException(t, errors.New("unexpected"))

	attrs := attribute.NewSet(sp.Events()[0].Attributes...)
	assertAttribute(t, attrs, string(CategoryAttribute), string(Internal))
}

func assertAttribute(t *testing.T, attrs attribute.Set, key string, want any) {
	t.Helper()
	v, ok := attrs.Value(attribute.Key(key))
	require.True(t, ok, "missing attribute %s", key)
	assert.Equal(t, want, v.AsInterface())
}

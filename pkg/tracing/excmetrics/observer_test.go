// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package excmetrics

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/attribute"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
)

func newHarness(t *testing.T) (trace.Tracer, *sdkmetric.ManualReader) {
	t.Helper()
	reader := sdkmetric.NewManualReader()
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(NewObserver(mp)))
	t.Cleanup(func() { require.NoError(t, tp.Shutdown(context.Background())) })
	return tp.Tracer("test"), reader
}

func points(t *testing.T, reader *sdkmetric.ManualReader) []metricdata.DataPoint[int64] {
	t.Helper()
	var rm metricdata.ResourceMetrics
	require.NoError(t, reader.Collect(context.Background(), &rm))
	for _, sm := range rm.ScopeMetrics {
		for _, m := range sm.Metrics {
			if m.Name != exceptionsMetricName {
				continue
			}
			sum, ok := m.Data.(metricdata.Sum[int64])
			require.True(t, ok, "%s is not an int64 sum", exceptionsMetricName)
			return sum.DataPoints
		}
	}
	return nil
}

func attrMap(set attribute.Set) map[string]string {
	out := map[string]string{}
	for _, kv := range set.ToSlice() {
		out[string(kv.Key)] = kv.Value.Emit()
	}
	return out
}

func TestObserverCountsTypedExceptions(t *testing.T) {
	tracer, reader := newHarness(t)

	_, span := tracer.Start(context.Background(), "Fetch Driver Profile")
	exceptions.Record(span, exceptions.NewRedisTimeout("redis timeout"))
	span.End()

	found := points(t, reader)
	require.Len(t, found, 1)
	assert.Equal(t, int64(1), found[0].Value)

	attrs := attrMap(found[0].Attributes)
	assert.Equal(t, "RedisTimeoutError", attrs["exception.type"])
	assert.Equal(t, "timeout", attrs["error.category"])
	assert.Equal(t, "true", attrs["error.handled"])
	assert.Equal(t, "Fetch Driver Profile", attrs["span.name"])
}

func TestObserverGroupsMultipleEventsSeparately(t *testing.T) {
	tracer, reader := newHarness(t)

	_, span := tracer.Start(context.Background(), "Lookup Customer Profile")
	exceptions.Record(span, exceptions.NewCustomerNotFound("no such customer"))
	span.End()

	_, other := tracer.Start(context.Background(), "Fetch Customer Record")
	exceptions.Record(other, exceptions.NewDatabaseUnavailable("database down"))
	other.End()

	found := points(t, reader)
	require.Len(t, found, 2)

	byType := map[string]map[string]string{}
	for _, p := range found {
		attrs := attrMap(p.Attributes)
		byType[attrs["exception.type"]] = attrs
	}
	assert.Equal(t, "not_found", byType["CustomerNotFoundError"]["error.category"])
	assert.Equal(t, "unavailable", byType["DatabaseUnavailableError"]["error.category"])
}

func TestObserverFallsBackForUntypedErrors(t *testing.T) {
	tracer, reader := newHarness(t)

	_, span := tracer.Start(context.Background(), "Compute")
	span.RecordError(errors.New("boom"))
	span.End()

	found := points(t, reader)
	require.Len(t, found, 1)

	attrs := attrMap(found[0].Attributes)
	assert.Equal(t, "errorString", attrs["exception.type"])
	assert.Equal(t, "internal", attrs["error.category"])
	assert.Equal(t, "false", attrs["error.handled"])
}

func TestObserverRecordsTraceExemplars(t *testing.T) {
	tracer, reader := newHarness(t)

	_, span := tracer.Start(context.Background(), "Fetch Driver Profile")
	exceptions.Record(span, exceptions.NewRedisTimeout("redis timeout"))
	span.End()

	found := points(t, reader)
	require.Len(t, found, 1)
	require.NotEmpty(t, found[0].Exemplars, "exception counter should carry a trace exemplar")
	assert.True(t, trace.TraceID(found[0].Exemplars[0].TraceID).IsValid())
}

func TestObserverIgnoresSpansWithoutExceptions(t *testing.T) {
	tracer, reader := newHarness(t)

	_, span := tracer.Start(context.Background(), "Get Driver")
	span.End()

	assert.Empty(t, points(t, reader))
}

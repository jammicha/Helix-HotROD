// Copyright (c) 2023 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package rpcmetrics

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"

	"github.com/jaegertracing/jaeger/internal/telemetry/otelsemconv"
)

type sumPoint struct {
	attrs map[string]string
	value int64
}

type histPoint struct {
	attrs     map[string]string
	count     uint64
	sum       float64
	exemplars int
	traceIDs  [][]byte
}

type testHarness struct {
	tracer trace.Tracer
	reader *sdkmetric.ManualReader
}

func newTestHarness(t *testing.T) *testHarness {
	t.Helper()
	reader := sdkmetric.NewManualReader()
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(NewObserver(mp, DefaultNameNormalizer)))
	t.Cleanup(func() {
		require.NoError(t, tp.Shutdown(context.Background()))
	})
	return &testHarness{tracer: tp.Tracer("test"), reader: reader}
}

func (h *testHarness) emit(t *testing.T, name string, kind trace.SpanKind, err bool, attrs ...attribute.KeyValue) {
	t.Helper()
	start := time.Now()
	_, span := h.tracer.Start(context.Background(), name,
		trace.WithSpanKind(kind),
		trace.WithTimestamp(start),
	)
	span.SetAttributes(attrs...)
	if err {
		span.SetStatus(codes.Error, "an error occurred")
	}
	span.End(trace.WithTimestamp(start.Add(50 * time.Millisecond)))
}

func (h *testHarness) collect(t *testing.T) metricdata.ResourceMetrics {
	t.Helper()
	var rm metricdata.ResourceMetrics
	require.NoError(t, h.reader.Collect(context.Background(), &rm))
	return rm
}

func attrMap(set attribute.Set) map[string]string {
	out := map[string]string{}
	for _, kv := range set.ToSlice() {
		out[string(kv.Key)] = kv.Value.Emit()
	}
	return out
}

func (h *testHarness) sums(t *testing.T, name string) []sumPoint {
	t.Helper()
	var out []sumPoint
	for _, sm := range h.collect(t).ScopeMetrics {
		for _, m := range sm.Metrics {
			if m.Name != name {
				continue
			}
			sum, ok := m.Data.(metricdata.Sum[int64])
			require.True(t, ok, "metric %s is not an int64 sum", name)
			for _, dp := range sum.DataPoints {
				out = append(out, sumPoint{attrs: attrMap(dp.Attributes), value: dp.Value})
			}
		}
	}
	return out
}

func (h *testHarness) histograms(t *testing.T, name string) []histPoint {
	t.Helper()
	var out []histPoint
	for _, sm := range h.collect(t).ScopeMetrics {
		for _, m := range sm.Metrics {
			if m.Name != name {
				continue
			}
			hist, ok := m.Data.(metricdata.Histogram[float64])
			require.True(t, ok, "metric %s is not a float64 histogram", name)
			for _, dp := range hist.DataPoints {
				point := histPoint{attrs: attrMap(dp.Attributes), count: dp.Count, sum: dp.Sum, exemplars: len(dp.Exemplars)}
				for _, ex := range dp.Exemplars {
					point.traceIDs = append(point.traceIDs, ex.TraceID)
				}
				out = append(out, point)
			}
		}
	}
	return out
}

func findSum(points []sumPoint, key, value string) *sumPoint {
	for i := range points {
		if points[i].attrs[key] == value {
			return &points[i]
		}
	}
	return nil
}

func TestObserver_CountsOnlyServerSpans(t *testing.T) {
	h := newTestHarness(t)

	h.emit(t, "local-span", trace.SpanKindInternal, false)
	h.emit(t, "get-user", trace.SpanKindServer, false)
	h.emit(t, "get-user-client", trace.SpanKindClient, false)

	points := h.sums(t, "hotrod.server.requests")
	require.Len(t, points, 1, "only server spans should be recorded")

	assert.Equal(t, int64(1), findSum(points, endpointNameMetricTag, "get_user").value)
	assert.Equal(t, "false", findSum(points, endpointNameMetricTag, "get_user").attrs[errorMetricTag])
}

func TestObserver_ErrorAttribute(t *testing.T) {
	h := newTestHarness(t)

	h.emit(t, "get-user", trace.SpanKindServer, false)
	h.emit(t, "get-user", trace.SpanKindServer, true)

	points := h.sums(t, "hotrod.server.requests")
	require.Len(t, points, 2)

	okPoint := findSum(points, errorMetricTag, "false")
	failedPoint := findSum(points, errorMetricTag, "true")
	require.NotNil(t, okPoint)
	require.NotNil(t, failedPoint)
	assert.Equal(t, int64(1), okPoint.value)
	assert.Equal(t, int64(1), failedPoint.value)
}

func TestObserver_DurationHistogram(t *testing.T) {
	h := newTestHarness(t)
	h.emit(t, "get-user", trace.SpanKindServer, false)

	points := h.histograms(t, "hotrod.server.request.duration")
	require.Len(t, points, 1)
	assert.Equal(t, uint64(1), points[0].count)
	assert.Equal(t, float64(50), points[0].sum)
}

func TestObserver_RecordsTraceExemplars(t *testing.T) {
	h := newTestHarness(t)
	h.emit(t, "get-user", trace.SpanKindServer, false)

	points := h.histograms(t, "hotrod.server.request.duration")
	require.Len(t, points, 1)
	require.NotZero(t, points[0].exemplars, "expected a trace exemplar on the duration histogram")
	assert.True(t, trace.TraceID(points[0].traceIDs[0]).IsValid(), "exemplar should carry a valid trace id")
}

func TestObserver_HTTPStatusClasses(t *testing.T) {
	for _, tc := range []struct {
		code  int
		class string
	}{
		{code: 200, class: "2xx"},
		{code: 404, class: "4xx"},
		{code: 500, class: "5xx"},
	} {
		t.Run(fmt.Sprintf("%d", tc.code), func(t *testing.T) {
			h := newTestHarness(t)
			h.emit(t, "span", trace.SpanKindServer, false, otelsemconv.HTTPResponseStatusCode(tc.code))

			points := h.sums(t, "hotrod.server.response.status_code")
			require.Len(t, points, 1)
			assert.Equal(t, tc.class, points[0].attrs[statusCodeMetricTag])
			assert.Equal(t, int64(1), points[0].value)
		})
	}
}

func TestObserver_IgnoresOutOfRangeStatusCodes(t *testing.T) {
	h := newTestHarness(t)
	h.emit(t, "span", trace.SpanKindServer, false, otelsemconv.HTTPResponseStatusCode(100))
	h.emit(t, "span", trace.SpanKindServer, false, otelsemconv.HTTPResponseStatusCode(600))

	assert.Empty(t, h.sums(t, "hotrod.server.response.status_code"))
}

func TestObserver_EndpointOverflow(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	mp := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader))
	observer := NewObserver(mp, DefaultNameNormalizer)
	observer.endpoints = newNormalizedEndpoints(1, DefaultNameNormalizer)

	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(observer))
	h := &testHarness{tracer: tp.Tracer("test"), reader: reader}

	h.emit(t, "first", trace.SpanKindServer, false)
	h.emit(t, "second", trace.SpanKindServer, false)

	points := h.sums(t, "hotrod.server.requests")
	require.Len(t, points, 2)
	assert.NotNil(t, findSum(points, endpointNameMetricTag, "first"))
	assert.NotNil(t, findSum(points, endpointNameMetricTag, otherEndpointsPlaceholder))
}

// Copyright (c) 2023 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package rpcmetrics

import (
	"context"
	"net/http"
	"strconv"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"

	"github.com/jaegertracing/jaeger/internal/telemetry/otelsemconv"
)

const (
	instrumentationScope      = "github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing/rpcmetrics"
	instrumentationVersion    = "1.0.0"
	otherEndpointsPlaceholder = "other"
	endpointNameMetricTag     = "endpoint"
	statusCodeMetricTag       = "status_code"
	errorMetricTag            = "error"
)

const defaultMaxNumberOfEndpoints = 200

var _ sdktrace.SpanProcessor = (*Observer)(nil)

// Observer converts finished server spans into OTel metrics: request counts,
// a duration histogram, and HTTP status-class counters. It is registered as a
// span processor, so instrumentation stays in one place regardless of the
// transport (HTTP or gRPC).
type Observer struct {
	requests   metric.Int64Counter
	duration   metric.Float64Histogram
	httpStatus metric.Int64Counter
	endpoints  *normalizedEndpoints
}

// NewObserver creates a new observer that emits OTel metrics via mp.
func NewObserver(mp metric.MeterProvider, normalizer NameNormalizer) *Observer {
	meter := mp.Meter(
		instrumentationScope,
		metric.WithInstrumentationVersion(instrumentationVersion),
	)

	requests, _ := meter.Int64Counter(
		"hotrod.server.requests",
		metric.WithDescription("Number of server requests."),
		metric.WithUnit("{request}"),
	)
	duration, _ := meter.Float64Histogram(
		"hotrod.server.request.duration",
		metric.WithDescription("Duration of server requests."),
		metric.WithUnit("ms"),
		metric.WithExplicitBucketBoundaries(5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000),
	)
	httpStatus, _ := meter.Int64Counter(
		"hotrod.server.response.status_code",
		metric.WithDescription("Number of server responses by HTTP status class."),
		metric.WithUnit("{response}"),
	)

	return &Observer{
		requests:   requests,
		duration:   duration,
		httpStatus: httpStatus,
		endpoints:  newNormalizedEndpoints(defaultMaxNumberOfEndpoints, normalizer),
	}
}

func (*Observer) OnStart(context.Context /* parent */, sdktrace.ReadWriteSpan) {}

func (o *Observer) OnEnd(sp sdktrace.ReadOnlySpan) {
	operationName := sp.Name()
	if operationName == "" {
		return
	}
	if sp.SpanKind() != trace.SpanKindServer {
		return
	}

	endpoint := o.endpoints.normalize(operationName)
	if endpoint == "" {
		endpoint = otherEndpointsPlaceholder
	}

	// Record with the span context attached so the SDK can store a trace
	// exemplar next to the measurement.
	ctx := trace.ContextWithSpanContext(context.Background(), sp.SpanContext())

	attrs := metric.WithAttributes(
		attribute.String(endpointNameMetricTag, endpoint),
		attribute.Bool(errorMetricTag, sp.Status().Code == codes.Error),
	)
	o.requests.Add(ctx, 1, attrs)
	o.duration.Record(ctx, float64(sp.EndTime().Sub(sp.StartTime()).Milliseconds()), attrs)

	for _, attr := range sp.Attributes() {
		if string(attr.Key) != string(otelsemconv.HTTPResponseStatusCodeKey) {
			continue
		}
		code, ok := statusCode(attr.Value)
		if !ok {
			continue
		}
		if class := statusClass(code); class != "" {
			o.httpStatus.Add(ctx, 1, metric.WithAttributes(
				attribute.String(endpointNameMetricTag, endpoint),
				attribute.String(statusCodeMetricTag, class),
			))
		}
	}
}

func (*Observer) Shutdown(context.Context) error { return nil }

func (*Observer) ForceFlush(context.Context) error { return nil }

func statusCode(v attribute.Value) (int64, bool) {
	switch v.Type() {
	case attribute.INT64:
		return v.AsInt64(), true
	case attribute.STRING:
		n, err := strconv.ParseInt(v.AsString(), 10, 64)
		return n, err == nil
	default:
		return 0, false
	}
}

// statusClass maps a status code to its class (2xx, 3xx, 4xx, 5xx).
// Codes outside standard ranges (< 200 or >= 600) return "".
func statusClass(statusCode int64) string {
	switch {
	case statusCode >= http.StatusOK && statusCode < http.StatusMultipleChoices:
		return "2xx"
	case statusCode >= http.StatusMultipleChoices && statusCode < http.StatusBadRequest:
		return "3xx"
	case statusCode >= http.StatusBadRequest && statusCode < http.StatusInternalServerError:
		return "4xx"
	case statusCode >= http.StatusInternalServerError && statusCode < 600:
		return "5xx"
	default:
		return ""
	}
}

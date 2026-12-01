// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

// Package excmetrics turns OTel exception span events into metrics so an
// exceptions dashboard can chart rate-by-type without scanning events.
package excmetrics

import (
	"context"
	"strings"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	semconv "go.opentelemetry.io/otel/semconv/v1.41.0"
	"go.opentelemetry.io/otel/trace"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
)

const (
	instrumentationScope   = "github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing/excmetrics"
	instrumentationVersion = "1.0.0"
	exceptionsMetricName   = "hotrod.exceptions"
	spanNameAttribute      = attribute.Key("span.name")
)

var _ sdktrace.SpanProcessor = (*Observer)(nil)

// Observer counts exception events recorded on finished spans.
type Observer struct {
	counter metric.Int64Counter
}

// NewObserver creates an observer that emits hotrod.exceptions via mp.
func NewObserver(mp metric.MeterProvider) *Observer {
	meter := mp.Meter(
		instrumentationScope,
		metric.WithInstrumentationVersion(instrumentationVersion),
	)
	counter, _ := meter.Int64Counter(
		exceptionsMetricName,
		metric.WithDescription("Number of exceptions recorded on spans, by type and category."),
		metric.WithUnit("{exception}"),
	)
	return &Observer{counter: counter}
}

// OnStart implements sdktrace.SpanProcessor.
func (*Observer) OnStart(context.Context, sdktrace.ReadWriteSpan) {}

// OnEnd implements sdktrace.SpanProcessor.
func (o *Observer) OnEnd(sp sdktrace.ReadOnlySpan) {
	for _, ev := range sp.Events() {
		if ev.Name != semconv.ExceptionEventName {
			continue
		}

		attrs := attribute.NewSet(ev.Attributes...)
		typeName, ok := stringValue(attrs, semconv.ExceptionTypeKey)
		if !ok || typeName == "" {
			continue
		}
		typeName = shortName(typeName)

		category := exceptions.CategoryOfTypeName(typeName)
		if v, ok := stringValue(attrs, exceptions.CategoryAttribute); ok {
			category = exceptions.Category(v)
		}

		handled := false
		if v, ok := attrs.Value(exceptions.HandledAttribute); ok {
			handled = v.AsBool()
		}

		// Carry the span context so the SDK records a trace exemplar next to
		// the measurement, letting a dashboard jump to the failing request.
		ctx := trace.ContextWithSpanContext(context.Background(), sp.SpanContext())
		o.counter.Add(ctx, 1, metric.WithAttributes(
			attribute.String(string(exceptions.TypeAttribute), typeName),
			attribute.String(string(exceptions.CategoryAttribute), string(category)),
			attribute.Bool(string(exceptions.HandledAttribute), handled),
			spanNameAttribute.String(sp.Name()),
		))
	}
}

// Shutdown implements sdktrace.SpanProcessor.
func (*Observer) Shutdown(context.Context) error { return nil }

// ForceFlush implements sdktrace.SpanProcessor.
func (*Observer) ForceFlush(context.Context) error { return nil }

func stringValue(attrs attribute.Set, key attribute.Key) (string, bool) {
	v, ok := attrs.Value(key)
	if !ok || v.Type() != attribute.STRING {
		return "", false
	}
	return v.AsString(), true
}

// shortName trims the Go package qualifier, e.g.
// ".../pkg/exceptions.CustomerNotFoundError" -> "CustomerNotFoundError".
func shortName(typeName string) string {
	if i := strings.LastIndex(typeName, "."); i >= 0 {
		typeName = typeName[i+1:]
	}
	return strings.TrimPrefix(typeName, "*")
}

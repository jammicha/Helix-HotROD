// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/baggage"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.uber.org/zap"
)

func spanAttributes(t *testing.T) map[string]string {
	t.Helper()

	sr := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(
		sdktrace.WithSpanProcessor(NewBaggageSpanProcessor(zap.NewNop())),
		sdktrace.WithSpanProcessor(sr),
	)
	t.Cleanup(func() { require.NoError(t, tp.Shutdown(context.Background())) })

	bag, err := baggage.Parse("scenario.id=route_saturation,scenario.run_id=01JABCDEF,tg.clean=1,unrelated=ignored")
	require.NoError(t, err)

	_, span := tp.Tracer("test").Start(baggage.ContextWithBaggage(context.Background(), bag), "span")
	span.End()

	spans := sr.Ended()
	require.Len(t, spans, 1)

	attrs := map[string]string{}
	for _, kv := range spans[0].Attributes() {
		attrs[string(kv.Key)] = kv.Value.Emit()
	}
	return attrs
}

func TestBaggageSpanProcessor_PromotesDefaultKeys(t *testing.T) {
	t.Setenv("OTEL_BAGGAGE_SPAN_ATTRIBUTES", "")

	attrs := spanAttributes(t)

	assert.Equal(t, "route_saturation", attrs["scenario.id"])
	assert.Equal(t, "01JABCDEF", attrs["scenario.run_id"])
	assert.Equal(t, "1", attrs["tg.clean"])
	assert.NotContains(t, attrs, "unrelated", "unlisted baggage must not be promoted")
}

func TestBaggageSpanProcessor_HonorsConfiguredKeys(t *testing.T) {
	t.Setenv("OTEL_BAGGAGE_SPAN_ATTRIBUTES", " scenario.id , unrelated ")

	attrs := spanAttributes(t)

	assert.Equal(t, "route_saturation", attrs["scenario.id"])
	assert.Equal(t, "ignored", attrs["unrelated"])
	assert.NotContains(t, attrs, "tg.clean", "keys not listed in the env var must not be promoted")
}

func TestBaggageSpanProcessor_NoBaggageIsNoop(t *testing.T) {
	t.Setenv("OTEL_BAGGAGE_SPAN_ATTRIBUTES", "")

	sr := tracetest.NewSpanRecorder()
	tp := sdktrace.NewTracerProvider(
		sdktrace.WithSpanProcessor(NewBaggageSpanProcessor(zap.NewNop())),
		sdktrace.WithSpanProcessor(sr),
	)
	t.Cleanup(func() { require.NoError(t, tp.Shutdown(context.Background())) })

	_, span := tp.Tracer("test").Start(context.Background(), "span")
	span.End()

	require.Len(t, sr.Ended(), 1)
	assert.Empty(t, sr.Ended()[0].Attributes())
}

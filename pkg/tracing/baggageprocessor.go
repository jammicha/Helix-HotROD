// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"context"
	"os"
	"strings"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/baggage"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.uber.org/zap"
)

// defaultBaggageSpanAttributes is the set of baggage keys promoted onto spans
// when OTEL_BAGGAGE_SPAN_ATTRIBUTES is not set.
var defaultBaggageSpanAttributes = []string{
	"scenario.id",
	"scenario.run_id",
	"scenario.mode",
	"tg.clean",
	"tg.fast_customer",
	"tg.cascade",
}

// BaggageSpanProcessor copies selected baggage members onto each span as
// attributes at span start. Baggage is context-only and invisible to a tracing
// backend until it is materialized, so this makes scenario/correlation data
// queryable in Helix (or any backend) without per-call-site code.
type BaggageSpanProcessor struct {
	keys   []string
	logger *zap.Logger
}

// NewBaggageSpanProcessor creates a processor promoting the keys listed in
// OTEL_BAGGAGE_SPAN_ATTRIBUTES (comma separated), or a sensible default.
func NewBaggageSpanProcessor(logger *zap.Logger) *BaggageSpanProcessor {
	keys := defaultBaggageSpanAttributes
	if raw := os.Getenv("OTEL_BAGGAGE_SPAN_ATTRIBUTES"); raw != "" {
		keys = nil
		for _, k := range strings.Split(raw, ",") {
			if k = strings.TrimSpace(k); k != "" {
				keys = append(keys, k)
			}
		}
	}
	logger.Debug("promoting baggage to span attributes", zap.Strings("keys", keys))
	return &BaggageSpanProcessor{keys: keys, logger: logger}
}

// OnStart implements sdktrace.SpanProcessor.
func (p *BaggageSpanProcessor) OnStart(ctx context.Context, span sdktrace.ReadWriteSpan) {
	bag := baggage.FromContext(ctx)
	if bag.Len() == 0 {
		return
	}
	attrs := make([]attribute.KeyValue, 0, len(p.keys))
	for _, key := range p.keys {
		if member := bag.Member(key); member.Key() != "" {
			attrs = append(attrs, attribute.String(key, member.Value()))
		}
	}
	if len(attrs) > 0 {
		span.SetAttributes(attrs...)
	}
}

// OnEnd implements sdktrace.SpanProcessor.
func (*BaggageSpanProcessor) OnEnd(sdktrace.ReadOnlySpan) {}

// Shutdown implements sdktrace.SpanProcessor.
func (*BaggageSpanProcessor) Shutdown(context.Context) error { return nil }

// ForceFlush implements sdktrace.SpanProcessor.
func (*BaggageSpanProcessor) ForceFlush(context.Context) error { return nil }

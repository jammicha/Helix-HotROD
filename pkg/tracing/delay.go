// Copyright (c) 2026 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package tracing

// LOCAL PATCH (hotrod): simulated network latency.
//
// The traffic generator already sets `chaos.delay` baggage, but it sleeps in its
// own root span, and traffic-generator spans are dropped from the Helix pipeline,
// so the delay was invisible in the trace store: traces never grew and the
// client-minus-server gap stayed at sub-millisecond.
//
// This transport sleeps *inside* the otelhttp client span, before the request is
// sent. The callee's server span is unaffected, so the extra time shows up as the
// gap between the caller's client span and the callee's server span, which is
// exactly the network latency an SRE cannot see in application spans.
//
// Scope is limited to one hop, the frontend call to the customer service, so a
// single request shows one clear gap instead of multiplying the delay across
// every downstream call.

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"go.opentelemetry.io/otel/baggage"
)

const (
	delayBaggageKey = "chaos.delay"
	maxDelay        = 120 * time.Second
)

// DelayDuration reads the chaos.delay baggage member and clamps it.
func DelayDuration(ctx context.Context) time.Duration {
	raw := baggage.FromContext(ctx).Member(delayBaggageKey).Value()
	if raw == "" {
		return 0
	}
	ms, err := strconv.Atoi(raw)
	if err != nil || ms <= 0 {
		return 0
	}
	delay := time.Duration(ms) * time.Millisecond
	if delay > maxDelay {
		return maxDelay
	}
	return delay
}

// delayTransport waits before delegating to the real transport, so the wait is
// inside the span that otelhttp creates around this RoundTrip.
type delayTransport struct {
	base       http.RoundTripper
	pathPrefix string
}

func (t delayTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if t.pathPrefix != "" && !strings.HasPrefix(req.URL.Path, t.pathPrefix) {
		return t.base.RoundTrip(req)
	}
	delay := DelayDuration(req.Context())
	if delay <= 0 {
		return t.base.RoundTrip(req)
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C:
		return t.base.RoundTrip(req)
	case <-req.Context().Done():
		return nil, req.Context().Err()
	}
}

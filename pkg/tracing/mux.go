// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"net/http"
	"strings"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
)

// NewServeMux creates a new TracedServeMux.
func NewServeMux(copyBaggage bool, tracer trace.TracerProvider, logger log.Factory) *TracedServeMux {
	return &TracedServeMux{
		mux:         http.NewServeMux(),
		copyBaggage: copyBaggage,
		tracer:      tracer,
		logger:      logger,
	}
}

// TracedServeMux is a wrapper around http.ServeMux that instruments handlers for tracing.
type TracedServeMux struct {
	mux         *http.ServeMux
	copyBaggage bool
	tracer      trace.TracerProvider
	logger      log.Factory
}

// Handle implements http.ServeMux#Handle, which is used to register new handler.
func (tm *TracedServeMux) Handle(pattern string, handler http.Handler) {
	tm.logger.Bg().Debug("registering traced handler", zap.String("endpoint", pattern))

	spanName := pattern
	if strings.HasSuffix(pattern, "/dispatch") {
		spanName = "Request Ride"
	} else if strings.HasSuffix(pattern, "/customer") {
		spanName = "Lookup Customer Profile"
	} else if strings.HasSuffix(pattern, "/route") {
		spanName = "Calculate Trip ETA"
	}

	middleware := otelhttp.NewHandler(
		traceResponseHandler(handler),
		spanName,
		otelhttp.WithTracerProvider(tm.tracer),
		otelhttp.WithSpanNameFormatter(func(operation string, r *http.Request) string {
			if strings.HasSuffix(r.URL.Path, "/dispatch") {
				baggageHeader := r.Header.Get("baggage")
				if baggageHeader != "" {
					parts := strings.Split(baggageHeader, ",")
					for _, part := range parts {
						kv := strings.Split(strings.TrimSpace(part), "=")
						if len(kv) == 2 && kv[0] == "scenario.id" {
							switch kv[1] {
							case "baseline":
								return "Standard Dispatch"
							case "error_storm":
								return "Bulk Load Validation"
							case "flaky_downstream":
								return "Flaky Storage Sync"
							case "black_friday":
								return "High-Concurrency Booking"
							case "route_saturation":
								return "Saturation Pool Simulation"
							case "mixed_load":
								return "Mixed Load Dispatch"
							case "cascading_failure":
								return "Ramped Load Test"
							}
						}
					}
				}
				return "Request Ride"
			}
			return operation
		}),
	)

	tm.mux.Handle(pattern, middleware)
}

// ServeHTTP implements http.ServeMux#ServeHTTP.
func (tm *TracedServeMux) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	tm.mux.ServeHTTP(w, r)
}

// Returns a handler that generates a traceresponse header.
// https://github.com/w3c/trace-context/blob/main/spec/21-http_response_header_format.md
func traceResponseHandler(handler http.Handler) http.Handler {
	// We use the standard TraceContext propagator, since the formats are identical.
	// But the propagator uses "traceparent" header name, so we inject it into a map
	// `carrier` and then use the result to set the "tracereponse" header.
	var prop propagation.TraceContext
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		carrier := make(map[string]string)
		prop.Inject(r.Context(), propagation.MapCarrier(carrier))
		w.Header().Add("traceresponse", carrier["traceparent"])
		handler.ServeHTTP(w, r)
	})
}

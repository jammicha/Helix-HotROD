// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"net/http"
	"strings"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/propagation"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
)

// NewServeMux creates a new TracedServeMux.
func NewServeMux(tracer trace.TracerProvider, logger log.Factory) *TracedServeMux {
	return &TracedServeMux{
		mux:    http.NewServeMux(),
		tracer: tracer,
		logger: logger,
	}
}

// TracedServeMux is a wrapper around http.ServeMux that instruments handlers for tracing.
type TracedServeMux struct {
	mux    *http.ServeMux
	tracer trace.TracerProvider
	logger log.Factory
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

	// On the dispatch entry point, tag the span with the scenario id + a one-line
	// "finding" (the demo punchline — what this trace reveals), so a presenter or
	// the viewer's attribute search can land on it directly.
	inner := traceResponseHandler(handler)
	if strings.HasSuffix(pattern, "/dispatch") {
		inner = demoAnnotate(inner)
	}

	middleware := otelhttp.NewHandler(
		inner,
		spanName,
		otelhttp.WithTracerProvider(tm.tracer),
		otelhttp.WithSpanNameFormatter(func(operation string, r *http.Request) string {
			if strings.HasSuffix(r.URL.Path, "/dispatch") {
				switch scenarioIDFromBaggage(r) {
				case "baseline":
					return "Normal Operations"
				case "error_storm":
					return "Unregistered Rider Surge"
				case "flaky_downstream":
					return "Flaky Driver-Location Service"
				case "black_friday":
					return "Corporate Fleet Surge"
				case "route_saturation":
					return "Rush-Hour Routing Overload"
				case "mixed_load":
					return "Production Traffic"
				case "cascading_failure":
					return "Flash-Sale Meltdown"
				case "error_zoo":
					return "Error Zoo"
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

// scenarioIDFromBaggage extracts the traffic-generator's scenario.id from the
// inbound W3C baggage header, or "" if absent.
func scenarioIDFromBaggage(r *http.Request) string {
	baggageHeader := r.Header.Get("baggage")
	if baggageHeader == "" {
		return ""
	}
	for _, part := range strings.Split(baggageHeader, ",") {
		kv := strings.Split(strings.TrimSpace(part), "=")
		if len(kv) == 2 && kv[0] == "scenario.id" {
			return kv[1]
		}
	}
	return ""
}

// demoFindingFor returns the one-line "what this trace reveals" punchline for a
// scenario, surfaced as the demo.finding span attribute on the dispatch entry.
func demoFindingFor(scenarioID string) string {
	switch scenarioID {
	case "baseline":
		return "Healthy baseline — clean, fast trace with no anomalies."
	case "error_storm":
		return "Failed customer lookups (500) — invalid/unknown accounts; drill into the failing operation."
	case "flaky_downstream":
		return "Handled retries — the driver-location cache flakes but recovers, so the request still succeeds."
	case "black_friday":
		return "Lock contention — concurrent lookups serialize on the customer record; see the 'Acquire customer-table lock' wait."
	case "route_saturation":
		return "Route worker-pool saturation — the per-driver route fan-out queues for a limited pool."
	case "mixed_load":
		return "Mixed production traffic — a realistic blend of healthy, failed, and slow requests."
	case "cascading_failure":
		return "Cascading failure — a customer-database outage propagates up to the dispatch entry point."
	case "error_zoo":
		return "Error Zoo — many failure modes at once; compare exception.type, error.category, and handled vs. failed."
	}
	return ""
}

// demoAnnotate tags the active (dispatch entry) span with customer.id, scenario.id
// and the demo.finding punchline, keyed off the request + the traffic-generator's
// baggage, so each scenario's takeaway — and the target customer — is queryable in
// the data itself.
func demoAnnotate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		span := trace.SpanFromContext(r.Context())
		// Tag the dispatch entry span with the customer id from the request so the
		// viewer's attribute search can filter/group traces by customer. The
		// traffic-generator's scenario.target_customer_id lives only on its own
		// spans, which filter/no_traffic_gen_to_helix keeps out of the Helix export,
		// so we surface the same value on a hotrod span that Helix does receive.
		if customerID := r.URL.Query().Get("customer"); customerID != "" {
			span.SetAttributes(attribute.String("customer.id", customerID))
		}
		if scenarioID := scenarioIDFromBaggage(r); scenarioID != "" {
			span.SetAttributes(attribute.String("scenario.id", scenarioID))
			if finding := demoFindingFor(scenarioID); finding != "" {
				span.SetAttributes(attribute.String("demo.finding", finding))
			}
		}
		next.ServeHTTP(w, r)
	})
}

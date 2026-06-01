// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package route

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"net/http"
	"time"

	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/delay"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/httperr"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/config"
)

// Server implements Route service
type Server struct {
	hostPort string
	tracer   trace.TracerProvider
	logger   log.Factory
}

// NewServer creates a new route.Server
func NewServer(hostPort string, tracer trace.TracerProvider, logger log.Factory) *Server {
	return &Server{
		hostPort: hostPort,
		tracer:   tracer,
		logger:   logger,
	}
}

// Run starts the Route server
func (s *Server) Run() error {
	mux := s.createServeMux()
	s.logger.Bg().Info("Starting", zap.String("address", "http://"+s.hostPort))
	server := &http.Server{
		Addr:              s.hostPort,
		Handler:           mux,
		ReadHeaderTimeout: 3 * time.Second,
	}
	return server.ListenAndServe()
}

func (s *Server) createServeMux() http.Handler {
	mux := tracing.NewServeMux(false, s.tracer, s.logger)
	mux.Handle("/route", http.HandlerFunc(s.route))
	mux.Handle("/debug/vars", http.HandlerFunc(movedToFrontend))
	mux.Handle("/metrics", http.HandlerFunc(movedToFrontend))
	return mux
}

func movedToFrontend(w http.ResponseWriter, _ *http.Request) {
	http.Error(w, "endpoint moved to the frontend service", http.StatusNotFound)
}

func (s *Server) route(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	span := trace.SpanFromContext(ctx)
	span.SetName("Calculate Trip ETA")
	s.logger.For(ctx).Info("HTTP request received", zap.String("method", r.Method), zap.Stringer("url", r.URL))
	pickup := r.URL.Query().Get("pickup")
	if pickup == "" {
		http.Error(w, "Missing required 'pickup' parameter", http.StatusBadRequest)
		return
	}

	dropoff := r.URL.Query().Get("dropoff")
	if dropoff == "" {
		http.Error(w, "Missing required 'dropoff' parameter", http.StatusBadRequest)
		return
	}

	s.logger.For(ctx).Debug(fmt.Sprintf("Beginning route calculation from %s to %s", pickup, dropoff), zap.String("pickup", pickup), zap.String("dropoff", dropoff))
	response := computeRoute(ctx, pickup, dropoff)
	s.logger.For(ctx).Debug(fmt.Sprintf("Route calculation completed: pickup=%s, dropoff=%s, eta=%s", pickup, dropoff, response.ETA), zap.Duration("eta", response.ETA))

	if response.ETA > 8*time.Minute {
		s.logger.For(ctx).Warn(fmt.Sprintf("Calculated route ETA exceeds standard SLAs: route from %s to %s took %s", pickup, dropoff, response.ETA), zap.String("pickup", pickup), zap.String("dropoff", dropoff), zap.Duration("eta", response.ETA))
	}

	data, err := json.Marshal(response)
	if httperr.HandleError(w, err, http.StatusInternalServerError) {
		span := trace.SpanFromContext(ctx)
		span.RecordError(err)
		span.SetStatus(codes.Error, err.Error())
		s.logger.For(ctx).Error("cannot marshal response", zap.Error(err))
		return
	}

	w.Header().Set("Content-Type", "application/json")
	w.Write(data)
}

func computeRoute(ctx context.Context, pickup, dropoff string) *Route {
	start := time.Now()
	defer func() {
		updateCalcStats(ctx, time.Since(start))
	}()

	// LOCAL PATCH (jaeger-hotrod): skip artificial calc delay when baggage
	// `tg.clean=1` is set (baseline scenario from traffic-generator).
	if tracing.BaggageItem(ctx, "tg.clean") != "1" {
		// Simulate expensive calculation
		delay.Sleep(config.RouteCalcDelay, config.RouteCalcDelayStdDev)
	}

	eta := math.Max(2, rand.NormFloat64()*3+5)
	return &Route{
		Pickup:  pickup,
		Dropoff: dropoff,
		ETA:     time.Duration(eta) * time.Minute,
	}
}

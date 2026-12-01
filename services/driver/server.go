// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package driver

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"strconv"
	"strings"

	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"google.golang.org/grpc"
	"google.golang.org/grpc/metadata"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
)

// maxDriverLookupAttempts is how many times a driver lookup is retried.
const maxDriverLookupAttempts = 3

// Server implements jaeger-demo-frontend service
type Server struct {
	hostPort string
	tracer   trace.Tracer
	logger   log.Factory
	redis    *Redis
	server   *grpc.Server
}

var _ DriverServiceServer = (*Server)(nil)

// NewServer creates a new driver.Server
func NewServer(
	hostPort string,
	tracerProvider trace.TracerProvider,
	meterProvider metric.MeterProvider,
	redisTracer trace.Tracer,
	logger log.Factory,
) *Server {
	server := grpc.NewServer(
		grpc.StatsHandler(otelgrpc.NewServerHandler(
			otelgrpc.WithTracerProvider(tracerProvider),
			// Giving otelgrpc a real meter provider enables its native
			// rpc.server.duration / rpc.server.request.size metrics.
			otelgrpc.WithMeterProvider(meterProvider),
		)),
	)
	return &Server{
		hostPort: hostPort,
		tracer:   tracerProvider.Tracer("driver"),
		logger:   logger,
		server:   server,
		redis:    newRedis(redisTracer, logger),
	}
}

// Run starts the Driver server
func (s *Server) Run() error {
	lis, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", s.hostPort)
	if err != nil {
		s.logger.Bg().Fatal("Unable to create http listener", zap.Error(err))
	}
	RegisterDriverServiceServer(s.server, s)
	s.logger.Bg().Info("Starting", zap.String("address", s.hostPort), zap.String("type", "gRPC"))
	err = s.server.Serve(lis)
	if err != nil {
		s.logger.Bg().Fatal("Unable to start gRPC server", zap.Error(err))
	}
	return err
}

// FindNearest implements gRPC driver interface
func (s *Server) FindNearest(ctx context.Context, location *DriverLocationRequest) (_ *DriverLocationResponse, retErr error) {
	// Advertise the domain exception type in the gRPC trailers so the caller
	// can rebuild it after the RPC boundary (see exceptions.FromTypeName).
	defer func() {
		if retErr == nil {
			return
		}
		if _, ok := exceptions.As(retErr); ok {
			_ = grpc.SetTrailer(ctx, metadata.Pairs(exceptions.ExceptionTypeHeader, exceptions.TypeName(retErr)))
		}
	}()

	span := trace.SpanFromContext(ctx)
	span.SetName("Locate Nearby Drivers")
	s.logger.For(ctx).Info("Searching for nearby drivers", zap.String("location", location.Location))
	driverIDs := s.redis.FindDriverIDs(ctx, location.Location)

	if len(driverIDs) == 0 {
		err := exceptions.NewNoDriversAvailable("no drivers available near " + location.Location)
		exceptions.Record(span, err)
		s.logger.For(ctx).Error("no drivers available", exceptions.LogFields(err)...)
		return nil, err
	}

	locations := make([]*DriverLocation, len(driverIDs))
	for i, driverID := range driverIDs {
		drv, err := s.getDriverWithRetry(ctx, driverID)
		if err != nil {
			s.logger.For(ctx).Error("Failed to get driver", exceptions.LogFields(err, zap.String("driver_id", driverID))...)
			return nil, err
		}
		locations[i] = &DriverLocation{
			DriverID: drv.DriverID,
			Location: drv.Location,
		}
	}
	s.logger.For(ctx).Info(
		"Search successful",
		zap.Int("driver_count", len(locations)),
		zap.String("locations", toJSON(locations)),
	)
	return &DriverLocationResponse{Locations: locations}, nil
}

// getDriverWithRetry looks up a driver, retrying up to maxDriverLookupAttempts
// times. Each attempt is its own span; retries are related to the failed
// attempt with a span link rather than a parent/child relationship, since the
// retry is a sibling of the attempt it replaces, not a child of it.
func (s *Server) getDriverWithRetry(ctx context.Context, driverID string) (Driver, error) {
	var (
		drv         Driver
		err         error
		prev        trace.SpanContext
		attemptCtx  context.Context
		attemptSpan trace.Span
	)
	for attempt := 1; attempt <= maxDriverLookupAttempts; attempt++ {
		opts := []trace.SpanStartOption{trace.WithSpanKind(trace.SpanKindClient)}
		if prev.IsValid() {
			opts = append(opts, trace.WithLinks(trace.Link{
				SpanContext: prev,
				Attributes: []attribute.KeyValue{
					attribute.Int("retry.previous_attempt", attempt-1),
				},
			}))
		}
		attemptCtx, attemptSpan = s.tracer.Start(ctx, "Get Driver Attempt", opts...)
		attemptSpan.SetAttributes(
			attribute.Int("retry.attempt", attempt),
			attribute.String("driver.id", driverID),
		)

		drv, err = s.redis.GetDriver(attemptCtx, driverID)
		if err == nil && !validLocation(drv.Location) {
			// A corrupt payload is not retryable — retrying would just return
			// the same bad record, so fail fast with a distinct type.
			corruptErr := exceptions.NewDriverProfileCorrupt(
				fmt.Sprintf("driver %s returned an unreadable location %q", driverID, drv.Location),
			)
			attemptSpan.SetAttributes(attribute.String("driver.location.raw", drv.Location))
			exceptions.Record(attemptSpan, corruptErr)
			attemptSpan.End()
			return Driver{}, corruptErr
		}
		if err != nil {
			exceptions.Record(attemptSpan, err)
		}
		attemptSpan.End()
		prev = attemptSpan.SpanContext()

		if err == nil {
			return drv, nil
		}
		s.logger.For(ctx).Error("Retrying GetDriver after error", exceptions.LogFields(err, zap.Int("retry_no", attempt))...)
	}
	return drv, err
}

// validLocation reports whether loc is a well-formed "x,y" coordinate pair.
func validLocation(loc string) bool {
	x, y, ok := strings.Cut(loc, ",")
	if !ok {
		return false
	}
	_, errX := strconv.Atoi(x)
	_, errY := strconv.Atoi(y)
	return errX == nil && errY == nil
}

func toJSON(v any) string {
	str, err := json.Marshal(v)
	if err != nil {
		return err.Error()
	}
	return string(str)
}

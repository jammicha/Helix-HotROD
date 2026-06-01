// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package driver

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"runtime/debug"
	"sync"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/delay"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/config"
	"github.com/jaegertracing/jaeger/internal/metrics"
)

// Redis is a simulator of remote Redis cache
type Redis struct {
	tracer trace.Tracer // simulate redis as a separate process
	logger log.Factory
	errorSimulator
}

func newRedis(otelExporter string, metricsFactory metrics.Factory, logger log.Factory) *Redis {
	tp := tracing.InitOTEL("redis-manual", otelExporter, metricsFactory, logger)
	return &Redis{
		tracer: tp.Tracer("redis-manual"),
		logger: logger,
	}
}

// FindDriverIDs finds IDs of drivers who are near the location.
func (r *Redis) FindDriverIDs(ctx context.Context, location string) []string {
	ctx, span := r.tracer.Start(ctx, "Search Driver Locations", trace.WithSpanKind(trace.SpanKindClient))
	span.SetAttributes(
		attribute.String("db.system", "redis"),
		attribute.String("db.statement", fmt.Sprintf("GEORADIUS drivers %s 10km", location)),
		attribute.Key("param.driver.location").String(location),
	)
	defer span.End()

	// LOCAL PATCH (jaeger-hotrod): skip artificial RPC delay when baggage
	// `tg.clean=1` is set (traffic-generator baseline scenario).
	if tracing.BaggageItem(ctx, "tg.clean") != "1" {
		// simulate RPC delay
		delay.Sleep(config.RedisFindDelay, config.RedisFindDelayStdDev)
	}

	drivers := make([]string, 10)
	for i := range drivers {
		// #nosec
		drivers[i] = fmt.Sprintf("T7%05dC", rand.Int()%100000)
	}
	r.logger.For(ctx).Info("Found drivers", zap.Strings("drivers", drivers))
	return drivers
}

// GetDriver returns driver and the current car location
func (r *Redis) GetDriver(ctx context.Context, driverID string) (Driver, error) {
	ctx, span := r.tracer.Start(ctx, "Fetch Driver Profile", trace.WithSpanKind(trace.SpanKindClient))
	span.SetAttributes(
		attribute.String("db.system", "redis"),
		attribute.String("db.statement", fmt.Sprintf("GET driver:%s", driverID)),
		attribute.Key("param.driverID").String(driverID),
	)
	defer span.End()

	r.logger.For(ctx).Debug(fmt.Sprintf("Fetching driver profile from cache for driver %s", driverID), zap.String("driver_id", driverID))

	// LOCAL PATCH (jaeger-hotrod): skip artificial delay AND the 1-in-5
	// timeout flake when baggage `tg.clean=1` is set (baseline scenario).
	if tracing.BaggageItem(ctx, "tg.clean") != "1" {
		// simulate RPC delay
		delay.Sleep(config.RedisGetDelay, config.RedisGetDelayStdDev)
		if err := r.checkError(); err != nil {
			r.logger.For(ctx).Warn(fmt.Sprintf("Redis connection flake: read timeout occurred for driver %s", driverID), zap.String("driver_id", driverID))
			span.RecordError(err,
				trace.WithAttributes(
					attribute.String("exception.stacktrace", string(debug.Stack())),
				),
			)
			span.SetStatus(codes.Error, "An error occurred")
			r.logger.For(ctx).Error("redis timeout", zap.String("driver_id", driverID), zap.Error(err))
			return Driver{}, err
		}
	}

	r.logger.For(ctx).Debug(fmt.Sprintf("Driver profile cache hit successfully for driver %s", driverID), zap.String("driverID", driverID))
	r.logger.For(ctx).Info("Got driver's ID", zap.String("driverID", driverID))

	// #nosec
	return Driver{
		DriverID: driverID,
		Location: fmt.Sprintf("%d,%d", rand.Int()%1000, rand.Int()%1000),
	}, nil
}

var errTimeout = errors.New("redis timeout")

type errorSimulator struct {
	sync.Mutex
	countTillError int
}

func (es *errorSimulator) checkError() error {
	es.Lock()
	es.countTillError--
	if es.countTillError > 0 {
		es.Unlock()
		return nil
	}
	es.countTillError = 5
	es.Unlock()
	delay.Sleep(2*config.RedisGetDelay, 0) // add more delay for "timeout"
	return errTimeout
}

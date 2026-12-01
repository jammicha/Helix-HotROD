// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package driver

import (
	"context"
	"fmt"
	"math/rand"
	"sync"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/delay"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/config"
)

// Redis is a simulator of remote Redis cache
type Redis struct {
	tracer trace.Tracer // simulate redis as a separate process
	logger log.Factory
	errorSimulator
}

func newRedis(tracer trace.Tracer, logger log.Factory) *Redis {
	return &Redis{
		tracer: tracer,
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

	// LOCAL PATCH (hotrod): skip artificial RPC delay when baggage
	// `tg.clean=1` is set (traffic-generator baseline scenario).
	if tracing.BaggageItem(ctx, "tg.clean") != "1" {
		// simulate RPC delay
		delay.Sleep(config.RedisFindDelay, config.RedisFindDelayStdDev)
	}

	// chaos.no_drivers simulates an empty geo index (e.g. a region with no
	// supply, or a stale driver-location cache).
	if tracing.BaggageItem(ctx, "chaos.no_drivers") == "1" {
		r.logger.For(ctx).Warn("No drivers found near location", zap.String("location", location))
		return nil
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

	// LOCAL PATCH (hotrod): skip artificial delay AND the 1-in-5
	// timeout flake when baggage `tg.clean=1` is set (baseline scenario).
	if tracing.BaggageItem(ctx, "tg.clean") != "1" {
		// simulate RPC delay
		delay.Sleep(config.RedisGetDelay, config.RedisGetDelayStdDev)
		if err := r.checkError(); err != nil {
			exceptions.Record(span, err)
			r.logger.For(ctx).Error("redis timeout", exceptions.LogFields(err, zap.String("driver_id", driverID))...)
			return Driver{}, err
		}
	}

	// chaos.driver_corrupt simulates a cache entry that deserializes into an
	// unusable record. The driver service validates it and fails fast.
	if tracing.BaggageItem(ctx, "chaos.driver_corrupt") == "1" {
		r.logger.For(ctx).Warn("Corrupt driver profile in cache", zap.String("driver_id", driverID))
		return Driver{
			DriverID: driverID,
			Location: "corrupt",
		}, nil
	}

	r.logger.For(ctx).Debug(fmt.Sprintf("Driver profile cache hit successfully for driver %s", driverID), zap.String("driverID", driverID))
	r.logger.For(ctx).Info("Got driver's ID", zap.String("driverID", driverID))

	// #nosec
	return Driver{
		DriverID: driverID,
		Location: fmt.Sprintf("%d,%d", rand.Int()%1000, rand.Int()%1000),
	}, nil
}

var errTimeout = exceptions.NewRedisTimeout("redis timeout")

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

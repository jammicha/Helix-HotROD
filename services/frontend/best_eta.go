// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package frontend

import (
	"context"
	"math"
	"sync"
	"time"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/baggage"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/pool"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/config"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/customer"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/driver"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/route"
)

type bestETA struct {
	customer customer.Interface
	driver   driver.Interface
	route    route.Interface
	pool     *pool.Pool
	tracer   trace.Tracer
	logger   log.Factory
}

// Response contains ETA for a trip.
type Response struct {
	Driver string
	ETA    time.Duration
}

func newBestETA(tracer trace.TracerProvider, meterProvider metric.MeterProvider, logger log.Factory, options ConfigOptions) *bestETA {
	return &bestETA{
		customer: customer.NewClient(
			tracer,
			logger.With(zap.String("component", "customer_client")),
			options.CustomerHostPort,
		),
		driver: driver.NewClient(
			tracer,
			meterProvider,
			logger.With(zap.String("component", "driver_client")),
			options.DriverHostPort,
		),
		route: route.NewClient(
			tracer,
			logger.With(zap.String("component", "route_client")),
			options.RouteHostPort,
		),
		pool:   pool.New(config.RouteWorkerPoolSize),
		tracer: tracer.Tracer("hotrod-frontend"),
		logger: logger,
	}
}

func (eta *bestETA) Get(ctx context.Context, customerID int) (*Response, error) {
	span := trace.SpanFromContext(ctx)

	cust, err := eta.customer.Get(ctx, customerID)
	if err != nil {
		return nil, err
	}
	eta.logger.For(ctx).Info("Found customer", zap.Any("customer", cust))
	span.AddEvent("customer.resolved", trace.WithAttributes(
		attribute.String("customer.id", cust.ID),
		attribute.String("customer.name", cust.Name),
		attribute.String("customer.location", cust.Location),
	))

	m, err := baggage.NewMember("customer", cust.Name)
	if err != nil {
		eta.logger.For(ctx).Error("cannot create baggage member", zap.Error(err))
	}
	bag := baggage.FromContext(ctx)
	bag, err = bag.SetMember(m)
	if err != nil {
		eta.logger.For(ctx).Error("cannot set baggage member", zap.Error(err))
	}
	ctx = baggage.ContextWithBaggage(ctx, bag)

	drivers, err := eta.driver.FindNearest(ctx, cust.Location)
	if err != nil {
		return nil, err
	}
	eta.logger.For(ctx).Info("Found drivers", zap.Any("drivers", drivers))
	span.AddEvent("drivers.found", trace.WithAttributes(
		attribute.Int("driver.count", len(drivers)),
	))

	results := eta.getRoutes(ctx, cust, drivers)
	eta.logger.For(ctx).Info("Found routes", zap.Any("routes", results))
	span.AddEvent("routes.evaluated", trace.WithAttributes(
		attribute.Int("route.count", len(results)),
	))

	resp := &Response{ETA: math.MaxInt64}
	for _, result := range results {
		if result.err != nil {
			return nil, result.err
		}
		if result.route.ETA < resp.ETA {
			resp.ETA = result.route.ETA
			resp.Driver = result.driver
		}
	}
	if resp.Driver == "" {
		return nil, exceptions.NewNoRouteAvailable("no routes found")
	}

	span.AddEvent("driver.assigned", trace.WithAttributes(
		attribute.String("driver.id", resp.Driver),
		attribute.Float64("eta.seconds", resp.ETA.Seconds()),
	))
	eta.logger.For(ctx).Info("Dispatch successful", zap.String("driver", resp.Driver), zap.String("eta", resp.ETA.String()))
	return resp, nil
}

type routeResult struct {
	driver string
	route  *route.Route
	err    error
}

// getRoutes calls Route service for each (customer, driver) pair
func (eta *bestETA) getRoutes(ctx context.Context, cust *customer.Customer, drivers []driver.Driver) []routeResult {
	results := make([]routeResult, 0, len(drivers))
	wg := sync.WaitGroup{}
	routesLock := sync.Mutex{}
	// chaos.pool_exhausted simulates the route fan-out pool being fully
	// saturated: the dispatch gives up waiting for a worker instead of fanning
	// out. Recorded once per dispatch so it does not multiply by driver count.
	if tracing.BaggageItem(ctx, "chaos.pool_exhausted") == "1" {
		_, waitSpan := eta.tracer.Start(ctx, "Queue for route worker", trace.WithSpanKind(trace.SpanKindInternal))
		err := exceptions.NewWorkerPoolExhausted("route worker pool saturated: no worker became available")
		exceptions.Record(waitSpan, err)
		waitSpan.End()
		return []routeResult{{err: err}}
	}
	for _, dd := range drivers {
		wg.Add(1)
		drv := dd // capture loop var
		// LOCAL PATCH (hotrod): span the time this task waits for a free
		// worker in the route pool, so route-pool saturation is a visible bar in
		// the waterfall instead of an invisible gap in the dispatch span.
		_, waitSpan := eta.tracer.Start(ctx, "Queue for route worker", trace.WithSpanKind(trace.SpanKindInternal))
		// Use worker pool to (potentially) execute requests in parallel
		eta.pool.Execute(func() {
			waitSpan.End() // a worker picked up the task — the queue wait is over
			route, err := eta.route.FindRoute(ctx, drv.Location, cust.Location)
			routesLock.Lock()
			results = append(results, routeResult{
				driver: drv.DriverID,
				route:  route,
				err:    err,
			})
			routesLock.Unlock()
			wg.Done()
		})
	}
	wg.Wait()
	return results
}

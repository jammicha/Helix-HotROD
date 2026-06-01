// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package customer

import (
	"context"
	"errors"
	"fmt"
	"runtime/debug"

	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/delay"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/config"
	"github.com/jaegertracing/jaeger/internal/telemetry/otelsemconv"
)

// ErrCustomerNotFound is returned when a customer is not found.
var ErrCustomerNotFound = errors.New("invalid customer ID")

// database simulates Customer repository implemented on top of an SQL database
type database struct {
	tracer    trace.Tracer
	logger    log.Factory
	customers map[int]*Customer
	lock      *tracing.Mutex
}

func newDatabase(tracer trace.Tracer, logger log.Factory) *database {
	return &database{
		tracer: tracer,
		logger: logger,
		lock: &tracing.Mutex{
			SessionBaggageKey: "request",
			LogFactory:        logger,
		},
		customers: map[int]*Customer{
			123: {
				ID:       "123",
				Name:     "Rachel's_Floral_Designs",
				Location: "115,277",
			},
			567: {
				ID:       "567",
				Name:     "Amazing_Coffee_Roasters",
				Location: "211,653",
			},
			392: {
				ID:       "392",
				Name:     "Trom_Chocolatier",
				Location: "577,322",
			},
			731: {
				ID:       "731",
				Name:     "Japanese_Desserts",
				Location: "728,326",
			},
		},
	}
}

func (d *database) Get(ctx context.Context, customerID int) (*Customer, error) {
	d.logger.For(ctx).Info("Loading customer", zap.Int("customer_id", customerID))
	d.logger.For(ctx).Debug(fmt.Sprintf("Initializing database session: db.system=mysql, db.name=customers for customer %d", customerID), zap.String("db.system", "mysql"), zap.String("db.name", "customers"))

	ctx, span := d.tracer.Start(ctx, "Fetch Customer Record", trace.WithSpanKind(trace.SpanKindClient))
	span.SetAttributes(
		otelsemconv.PeerServiceAttribute("mysql"),
		attribute.String("db.system", "mysql"),
		attribute.String("db.name", "customers"),
		attribute.String("db.statement", fmt.Sprintf("SELECT * FROM customer WHERE customer_id=%d", customerID)),
		attribute.
			Key("sql.query").
			String(fmt.Sprintf("SELECT * FROM customer WHERE customer_id=%d", customerID)),
	)
	defer span.End()

	// LOCAL PATCH (jaeger-hotrod): `tg.clean=1` (the "baseline" scenario) skips
	// the artificial mutex + delay so the trace shows hotrod's clean state.
	// `tg.fast_customer=1` (the route-saturation scenario) also skips them —
	// keeping customer lookups fast so the downstream *route worker pool* is the
	// visible bottleneck, instead of this mutex dominating upstream.
	clean := tracing.BaggageItem(ctx, "tg.clean") == "1"
	fastCustomer := tracing.BaggageItem(ctx, "tg.fast_customer") == "1"
	skipCustomerWork := clean || fastCustomer

	if !skipCustomerWork && !config.MySQLMutexDisabled {
		d.logger.For(ctx).Warn(fmt.Sprintf("Database lock contention detected: acquiring connection mutex for customer %d", customerID), zap.Int("customer_id", customerID))
		// Simulate a misconfigured connection pool that hands out one connection
		// at a time. Wrap the acquire in its own span so the queue *wait* is
		// visible as a distinct bar in the waterfall (the mutex records
		// mutex.wait_ms / mutex.contended on it) instead of being folded
		// invisibly into "Fetch Customer Record".
		lockCtx, lockSpan := d.tracer.Start(ctx, "Acquire customer-table lock", trace.WithSpanKind(trace.SpanKindInternal))
		d.lock.Lock(lockCtx)
		lockSpan.End()
		defer d.lock.Unlock()
		d.logger.For(ctx).Debug(fmt.Sprintf("Connection mutex acquired successfully for customer %d", customerID), zap.Int("customer_id", customerID))
	}

	if !skipCustomerWork {
		// simulate RPC delay
		delay.Sleep(config.MySQLGetDelay, config.MySQLGetDelayStdDev)
	}

	// LOCAL PATCH (jaeger-hotrod): the "Flash-Sale Meltdown" scenario sets
	// `tg.cascade=1` — simulate the customer database falling over under the
	// demand spike, so EVERY lookup (even valid IDs) fails here and the error
	// cascades up: Fetch Customer Record -> Lookup Customer Profile -> frontend
	// dispatch. Demonstrates a failure originating downstream and propagating to
	// the entry span.
	if tracing.BaggageItem(ctx, "tg.cascade") == "1" {
		err := errors.New("customer database unavailable")
		d.logger.For(ctx).Error(fmt.Sprintf("Customer database outage while loading customer %d", customerID), zap.Int("customer_id", customerID), zap.Error(err))
		span.RecordError(err, trace.WithAttributes(
			attribute.String("exception.stacktrace", string(debug.Stack())),
		))
		span.SetStatus(codes.Error, err.Error())
		return nil, err
	}

	if customer, ok := d.customers[customerID]; ok {
		d.logger.For(ctx).Debug(fmt.Sprintf("Database query execution finished successfully for customer %d (%s)", customerID, customer.Name), zap.Int("customer_id", customerID))
		return customer, nil
	}

	d.logger.For(ctx).Warn(fmt.Sprintf("Customer lookup failed: record not found in database for customer %d", customerID), zap.Int("customer_id", customerID))
	span.RecordError(ErrCustomerNotFound,
		trace.WithAttributes(
			attribute.String("exception.stacktrace", string(debug.Stack())),
		),
	)
	span.SetStatus(codes.Error, ErrCustomerNotFound.Error())
	return nil, ErrCustomerNotFound
}

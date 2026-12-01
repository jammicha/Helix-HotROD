// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package driver

import (
	"context"
	"time"

	"go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"
	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
)

// Client is a remote client that implements driver.Interface
type Client struct {
	logger log.Factory
	client DriverServiceClient
}

// NewClient creates a new driver.Client
func NewClient(tracerProvider trace.TracerProvider, meterProvider metric.MeterProvider, logger log.Factory, hostPort string) *Client {
	conn, err := grpc.NewClient(
		hostPort,
		grpc.WithTransportCredentials(insecure.NewCredentials()),
		grpc.WithStatsHandler(otelgrpc.NewClientHandler(
			otelgrpc.WithTracerProvider(tracerProvider),
			otelgrpc.WithMeterProvider(meterProvider),
		)),
	)
	if err != nil {
		logger.Bg().Fatal("Cannot create gRPC connection", zap.Error(err))
	}

	client := NewDriverServiceClient(conn)
	return &Client{
		logger: logger,
		client: client,
	}
}

// FindNearest implements driver.Interface#FindNearest as an RPC
func (c *Client) FindNearest(ctx context.Context, location string) ([]Driver, error) {
	c.logger.For(ctx).Info("Finding nearest drivers", zap.String("location", location))
	ctx, cancel := context.WithTimeout(ctx, 1*time.Second)
	defer cancel()
	var trailer metadata.MD
	response, err := c.client.FindNearest(ctx, &DriverLocationRequest{Location: location}, grpc.Trailer(&trailer))
	if err != nil {
		// Rebuild the callee's domain exception type from the trailer so the
		// caller's spans report the same exception.type.
		if typed := exceptions.FromTypeName(firstValue(trailer.Get(exceptions.ExceptionTypeHeader)), err.Error()); typed != nil {
			return nil, typed
		}
		return nil, err
	}
	return fromProto(response), nil
}

func firstValue(values []string) string {
	if len(values) == 0 {
		return ""
	}
	return values[0]
}

func fromProto(response *DriverLocationResponse) []Driver {
	retMe := make([]Driver, len(response.Locations))
	for i, result := range response.Locations {
		retMe[i] = Driver{
			DriverID: result.DriverID,
			Location: result.Location,
		}
	}
	return retMe
}

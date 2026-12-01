// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package cmd

import (
	"net"
	"strconv"

	"github.com/spf13/cobra"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/log"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing"
	"github.com/jaegertracing/jaeger/examples/hotrod/services/driver"
)

// driverCmd represents the driver command
var driverCmd = &cobra.Command{
	Use:   "driver",
	Short: "Starts Driver service",
	Long:  `Starts Driver service.`,
	RunE: func(_ *cobra.Command, _ /* args */ []string) error {
		zapLogger := logger.With(zap.String("service", "driver"))

		telemetry, err := tracing.InitOTEL("driver", otelExporter, zapLogger)
		if err != nil {
			return err
		}
		// The Redis cache is traced as its own service, simulating a separately
		// instrumented process.
		redisTelemetry, err := tracing.InitOTEL("redis-manual", otelExporter, zapLogger)
		if err != nil {
			return err
		}
		loggerProvider, err := tracing.InitLogger("driver", otelExporter, zapLogger)
		if err != nil {
			return err
		}

		server := driver.NewServer(
			net.JoinHostPort(driverHostname, strconv.Itoa(driverPort)),
			telemetry.TracerProvider(),
			telemetry.MeterProvider(),
			redisTelemetry.Tracer("redis-manual"),
			log.NewFactory(zapLogger).WithLoggerProvider(loggerProvider),
		)
		return logError(zapLogger, server.Run())
	},
}

func init() {
	RootCmd.AddCommand(driverCmd)
}

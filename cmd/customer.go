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
	"github.com/jaegertracing/jaeger/examples/hotrod/services/customer"
)

// customerCmd represents the customer command
var customerCmd = &cobra.Command{
	Use:   "customer",
	Short: "Starts Customer service",
	Long:  `Starts Customer service.`,
	RunE: func(_ *cobra.Command, _ /* args */ []string) error {
		zapLogger := logger.With(zap.String("service", "customer"))

		telemetry, err := tracing.InitOTEL("customer", otelExporter, zapLogger)
		if err != nil {
			return err
		}
		// The MySQL access layer is traced as its own service, simulating a
		// separately instrumented process.
		mysqlTelemetry, err := tracing.InitOTEL("mysql", otelExporter, zapLogger)
		if err != nil {
			return err
		}
		loggerProvider, err := tracing.InitLogger("customer", otelExporter, zapLogger)
		if err != nil {
			return err
		}

		server := customer.NewServer(
			net.JoinHostPort(customerHostname, strconv.Itoa(customerPort)),
			telemetry.TracerProvider(),
			mysqlTelemetry.Tracer("mysql"),
			log.NewFactory(zapLogger).WithLoggerProvider(loggerProvider),
		)
		return logError(zapLogger, server.Run())
	},
}

func init() {
	RootCmd.AddCommand(customerCmd)
}

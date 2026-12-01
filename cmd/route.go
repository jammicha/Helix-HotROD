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
	"github.com/jaegertracing/jaeger/examples/hotrod/services/route"
)

// routeCmd represents the route command
var routeCmd = &cobra.Command{
	Use:   "route",
	Short: "Starts Route service",
	Long:  `Starts Route service.`,
	RunE: func(_ *cobra.Command, _ /* args */ []string) error {
		zapLogger := logger.With(zap.String("service", "route"))

		telemetry, err := tracing.InitOTEL("route", otelExporter, zapLogger)
		if err != nil {
			return err
		}
		loggerProvider, err := tracing.InitLogger("route", otelExporter, zapLogger)
		if err != nil {
			return err
		}

		server := route.NewServer(
			net.JoinHostPort(routeHostname, strconv.Itoa(routePort)),
			telemetry.TracerProvider(),
			log.NewFactory(zapLogger).WithLoggerProvider(loggerProvider),
		)
		return logError(zapLogger, server.Run())
	},
}

func init() {
	RootCmd.AddCommand(routeCmd)
}

// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/exporters/otlp/otlplog/otlploghttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlpmetric/otlpmetrichttp"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace"
	"go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp"
	"go.opentelemetry.io/otel/exporters/stdout/stdoutlog"
	"go.opentelemetry.io/otel/exporters/stdout/stdoutmetric"
	"go.opentelemetry.io/otel/exporters/stdout/stdouttrace"
	otellog "go.opentelemetry.io/otel/log"
	otellogglobal "go.opentelemetry.io/otel/log/global"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/propagation"
	sdklog "go.opentelemetry.io/otel/sdk/log"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/exemplar"
	"go.opentelemetry.io/otel/sdk/resource"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/trace"
	"go.uber.org/zap"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing/excmetrics"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/tracing/rpcmetrics"
	"github.com/jaegertracing/jaeger/internal/telemetry/otelsemconv"
)

var (
	// propagatorOnce installs the W3C propagators exactly once per process.
	propagatorOnce sync.Once
	// globalOnce publishes the first service's providers as the process-wide
	// defaults. `hotrod all` runs every service in a single process, so each
	// service keeps its own explicit providers; only libraries that read the
	// OTel globals observe the first one.
	globalOnce sync.Once
)

// Telemetry bundles the OTel providers created for one logical service.
type Telemetry struct {
	tracerProvider trace.TracerProvider
	meterProvider  metric.MeterProvider
}

// TracerProvider returns the service's tracer provider.
func (t *Telemetry) TracerProvider() trace.TracerProvider { return t.tracerProvider }

// MeterProvider returns the service's meter provider.
func (t *Telemetry) MeterProvider() metric.MeterProvider { return t.meterProvider }

// Tracer creates a tracer scoped to name.
func (t *Telemetry) Tracer(name string) trace.Tracer { return t.tracerProvider.Tracer(name) }

// InitOTEL initializes the OpenTelemetry trace and metric SDKs for a service.
func InitOTEL(serviceName string, exporterType string, logger *zap.Logger) (*Telemetry, error) {
	propagatorOnce.Do(func() {
		otel.SetTextMapPropagator(
			propagation.NewCompositeTextMapPropagator(
				propagation.TraceContext{},
				propagation.Baggage{},
			),
		)
	})

	res, err := newResource(serviceName)
	if err != nil {
		return nil, fmt.Errorf("resource creation failed: %w", err)
	}

	mp, err := newMeterProvider(exporterType, res)
	if err != nil {
		return nil, err
	}

	tp, err := newTracerProvider(exporterType, res, mp, logger)
	if err != nil {
		return nil, err
	}

	globalOnce.Do(func() {
		otel.SetTracerProvider(tp)
		otel.SetMeterProvider(mp)
	})

	logger.Debug("Created OTEL providers", zap.String("service-name", serviceName))
	return &Telemetry{tracerProvider: tp, meterProvider: mp}, nil
}

// InitLogger initializes the OpenTelemetry logs SDK for a service.
func InitLogger(serviceName string, exporterType string, logger *zap.Logger) (otellog.LoggerProvider, error) {
	res, err := newResource(serviceName)
	if err != nil {
		return nil, fmt.Errorf("resource creation failed: %w", err)
	}

	var exp sdklog.Exporter
	switch exporterType {
	case "otlp":
		var opts []otlploghttp.Option
		if !withSecure() {
			opts = append(opts, otlploghttp.WithInsecure())
		}
		exp, err = otlploghttp.New(context.Background(), opts...)
	case "stdout":
		exp, err = stdoutlog.New(stdoutlog.WithPrettyPrint())
	default:
		return nil, fmt.Errorf("unrecognized exporter type %s", exporterType)
	}
	if err != nil {
		return nil, fmt.Errorf("cannot create log exporter: %w", err)
	}

	lp := sdklog.NewLoggerProvider(
		sdklog.WithResource(res),
		sdklog.WithProcessor(sdklog.NewBatchProcessor(exp)),
	)
	otellogglobal.SetLoggerProvider(lp)
	logger.Debug("Created OTEL logger provider", zap.String("service-name", serviceName))
	return lp, nil
}

// newResource builds the OTel resource shared by all signals.
func newResource(serviceName string) (*resource.Resource, error) {
	res, err := resource.New(
		context.Background(),
		// Let the SDK resource detectors decide the schema URL. Forcing
		// otelsemconv.SchemaURL (pinned by the vendored jaeger tree) conflicts
		// with the newer schema the OTel SDK's own detectors emit.
		// NB: WithProcess() also enables the process-owner detector, which
		// requires cgo or $USER and fataled in the scratch container. Use the
		// individual process detectors instead.
		resource.WithProcessPID(),
		resource.WithProcessExecutableName(),
		resource.WithProcessExecutablePath(),
		resource.WithProcessRuntimeName(),
		resource.WithProcessRuntimeVersion(),
		resource.WithProcessRuntimeDescription(),
		resource.WithTelemetrySDK(),
		resource.WithHost(),
		resource.WithOSType(),
		resource.WithAttributes(
			otelsemconv.ServiceNameAttribute(serviceName),
			attribute.String("service.version", "1.0.0"),
			attribute.String("service.namespace", "hotrod"),
			attribute.String("deployment.environment", "production"),
		),
		// Deploy-time overrides from OTEL_RESOURCE_ATTRIBUTES /
		// OTEL_SERVICE_NAME. Applied last so operators can override the
		// defaults per environment.
		resource.WithFromEnv(),
	)
	if err != nil {
		return nil, err
	}

	// `hotrod all` runs several logical services in one process, so the
	// per-service name must win over OTEL_SERVICE_NAME (which would otherwise
	// collapse every service to one name and destroy the service topology in
	// the backend). Merge it last so it takes precedence.
	if serviceName != "" {
		res, err = resource.Merge(
			res,
			resource.NewSchemaless(otelsemconv.ServiceNameAttribute(serviceName)),
		)
		if err != nil {
			return nil, err
		}
	}
	return res, nil
}

func newTracerProvider(
	exporterType string,
	res *resource.Resource,
	mp metric.MeterProvider,
	logger *zap.Logger,
) (trace.TracerProvider, error) {
	exp, err := createOtelExporter(exporterType)
	if err != nil {
		return nil, err
	}
	logger.Debug("using " + exporterType + " trace exporter")

	tp := sdktrace.NewTracerProvider(
		sdktrace.WithBatcher(exp, sdktrace.WithBatchTimeout(1000*time.Millisecond)),
		sdktrace.WithSpanProcessor(rpcmetrics.NewObserver(mp, rpcmetrics.DefaultNameNormalizer)),
		sdktrace.WithSpanProcessor(excmetrics.NewObserver(mp)),
		sdktrace.WithSpanProcessor(NewBaggageSpanProcessor(logger)),
		sdktrace.WithResource(res),
	)
	return tp, nil
}

func newMeterProvider(exporterType string, res *resource.Resource) (metric.MeterProvider, error) {
	var reader sdkmetric.Reader
	switch exporterType {
	case "otlp":
		var opts []otlpmetrichttp.Option
		if !withSecure() {
			opts = append(opts, otlpmetrichttp.WithInsecure())
		}
		exp, err := otlpmetrichttp.New(context.Background(), opts...)
		if err != nil {
			return nil, fmt.Errorf("cannot create metric exporter: %w", err)
		}
		reader = sdkmetric.NewPeriodicReader(exp, sdkmetric.WithInterval(15*time.Second))
	case "stdout":
		exp, err := stdoutmetric.New(stdoutmetric.WithPrettyPrint())
		if err != nil {
			return nil, fmt.Errorf("cannot create metric exporter: %w", err)
		}
		// Flush quickly so `-x stdout` shows metrics during a short demo run.
		reader = sdkmetric.NewPeriodicReader(exp, sdkmetric.WithInterval(5*time.Second))
	default:
		return nil, fmt.Errorf("unrecognized exporter type %s", exporterType)
	}

	return sdkmetric.NewMeterProvider(
		sdkmetric.WithResource(res),
		sdkmetric.WithReader(reader),
		// Record an exemplar for measurements taken while a sampled span is
		// active, so a metric datapoint can be traced back to a real request.
		sdkmetric.WithExemplarFilter(exemplar.TraceBasedFilter),
	), nil
}

// withSecure instructs the clients to use HTTPS scheme, instead of hotrod's desired default HTTP
func withSecure() bool {
	return strings.HasPrefix(os.Getenv("OTEL_EXPORTER_OTLP_ENDPOINT"), "https://") ||
		strings.ToLower(os.Getenv("OTEL_EXPORTER_OTLP_INSECURE")) == "false"
}

func createOtelExporter(exporterType string) (sdktrace.SpanExporter, error) {
	var exporter sdktrace.SpanExporter
	var err error
	switch exporterType {
	case "jaeger":
		return nil, errors.New("jaeger exporter is no longer supported, please use otlp")
	case "otlp":
		var opts []otlptracehttp.Option
		if !withSecure() {
			opts = []otlptracehttp.Option{otlptracehttp.WithInsecure()}
		}
		exporter, err = otlptrace.New(
			context.Background(),
			otlptracehttp.NewClient(opts...),
		)
	case "stdout":
		exporter, err = stdouttrace.New()
	default:
		return nil, fmt.Errorf("unrecognized exporter type %s", exporterType)
	}
	return exporter, err
}

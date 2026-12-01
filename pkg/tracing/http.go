// Copyright (c) 2019 The Jaeger Authors.
// Copyright (c) 2017 Uber Technologies, Inc.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel/trace"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/httperr"
)

// HTTPClient wraps an http.Client with tracing instrumentation.
type HTTPClient struct {
	TracerProvider trace.TracerProvider
	Client         *http.Client
}

func NewHTTPClient(tp trace.TracerProvider) *HTTPClient {
	return &HTTPClient{
		TracerProvider: tp,
		Client: &http.Client{
			// The delay transport sits inside the otelhttp span, so a
			// chaos.delay shows as the client-minus-server gap on the
			// frontend to customer hop rather than as caller self time.
			Transport: otelhttp.NewTransport(
				delayTransport{base: http.DefaultTransport, pathPrefix: "/customer"},
				otelhttp.WithTracerProvider(tp),
				otelhttp.WithSpanNameFormatter(func(_ string, r *http.Request) string {
					if strings.HasPrefix(r.URL.Path, "/customer") {
						return "Call Customer Service"
					}
					if strings.HasPrefix(r.URL.Path, "/route") {
						return "Call Route Service"
					}
					return "HTTP " + r.Method
				}),
			),
		},
	}
}

// GetJSON executes HTTP GET against specified url and tries to parse
// the response into the 'out' object.
func (c *HTTPClient) GetJSON(ctx context.Context, _ string /* endpoint */, url string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, http.NoBody)
	if err != nil {
		return err
	}

	res, err := c.Client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	if res.StatusCode >= http.StatusBadRequest {
		body, err := io.ReadAll(res.Body)
		if err != nil {
			return err
		}
		message := strings.TrimSpace(string(body))

		// Preserve the domain exception type advertised by the callee, so a
		// customer-not-found in the customer service is still a
		// CustomerNotFoundError on the caller's spans.
		if typed := exceptions.FromTypeName(res.Header.Get(exceptions.ExceptionTypeHeader), message); typed != nil {
			return typed
		}

		return httperr.StatusError{
			Code: res.StatusCode,
			Err:  errors.New(message),
		}
	}

	return json.NewDecoder(res.Body).Decode(out)
}

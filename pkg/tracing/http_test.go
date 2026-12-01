// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/trace/noop"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
)

func TestGetJSONRebuildsAdvertisedExceptionType(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set(exceptions.ExceptionTypeHeader, "CustomerNotFoundError")
		http.Error(w, "invalid customer ID", http.StatusNotFound)
	}))
	defer srv.Close()

	client := NewHTTPClient(noop.NewTracerProvider())
	var out map[string]any
	err := client.GetJSON(context.Background(), "/customer", srv.URL, &out)

	require.Error(t, err)
	assert.Equal(t, "CustomerNotFoundError", exceptions.TypeName(err))
	assert.Equal(t, exceptions.NotFound, exceptions.CategoryOf(err))
}

func TestGetJSONFallsBackToStatusError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "kaboom", http.StatusInternalServerError)
	}))
	defer srv.Close()

	client := NewHTTPClient(noop.NewTracerProvider())
	var out map[string]any
	err := client.GetJSON(context.Background(), "/route", srv.URL, &out)

	require.Error(t, err)
	assert.Equal(t, "StatusError", exceptions.TypeName(err))
	assert.Equal(t, "kaboom", err.Error())
}

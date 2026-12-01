// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package tracing

import (
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/sdk/resource"
)

func resourceValue(t *testing.T, res *resource.Resource, key string) string {
	t.Helper()
	v, ok := res.Set().Value(attribute.Key(key))
	require.True(t, ok, "resource is missing %s", key)
	return v.Emit()
}

func TestNewResourceKeepsPerServiceNameOverEnv(t *testing.T) {
	// `hotrod all` sets OTEL_SERVICE_NAME in Kubernetes; every logical service
	// must still report its own name or the backend topology collapses.
	t.Setenv("OTEL_SERVICE_NAME", "hotrod")
	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "deployment.environment=k8s-demo,team=observability-demo")

	res, err := newResource("frontend")
	require.NoError(t, err)

	assert.Equal(t, "frontend", resourceValue(t, res, "service.name"))
	assert.Equal(t, "k8s-demo", resourceValue(t, res, "deployment.environment"), "OTEL_RESOURCE_ATTRIBUTES should still win for non-service keys")
	assert.Equal(t, "observability-demo", resourceValue(t, res, "team"))
	assert.Equal(t, "hotrod", resourceValue(t, res, "service.namespace"))
}

func TestNewResourceDefaultsWithoutEnv(t *testing.T) {
	t.Setenv("OTEL_SERVICE_NAME", "")
	t.Setenv("OTEL_RESOURCE_ATTRIBUTES", "")

	res, err := newResource("customer")
	require.NoError(t, err)

	assert.Equal(t, "customer", resourceValue(t, res, "service.name"))
	assert.Equal(t, "production", resourceValue(t, res, "deployment.environment"))
	assert.Equal(t, "1.0.0", resourceValue(t, res, "service.version"))
}

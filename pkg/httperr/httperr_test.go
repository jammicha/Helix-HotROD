// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package httperr

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/jaegertracing/jaeger/examples/hotrod/pkg/exceptions"
)

func TestHandleErrorAdvertisesExceptionType(t *testing.T) {
	rec := httptest.NewRecorder()

	handled := HandleError(rec, StatusError{Code: http.StatusNotFound, Err: exceptions.ErrCustomerNotFound}, http.StatusInternalServerError)

	assert.True(t, handled)
	assert.Equal(t, http.StatusNotFound, rec.Code)
	assert.Equal(t, "CustomerNotFoundError", rec.Header().Get(exceptions.ExceptionTypeHeader))
}

func TestHandleErrorOmitsHeaderForUntypedErrors(t *testing.T) {
	rec := httptest.NewRecorder()

	handled := HandleError(rec, assert.AnError, http.StatusInternalServerError)

	assert.True(t, handled)
	assert.Equal(t, http.StatusInternalServerError, rec.Code)
	assert.Empty(t, rec.Header().Get(exceptions.ExceptionTypeHeader))
}

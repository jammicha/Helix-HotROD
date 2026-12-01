// Copyright (c) 2026 The Jaeger Authors.
// SPDX-License-Identifier: Apache-2.0

package driver

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestValidLocation(t *testing.T) {
	tests := []struct {
		location string
		want     bool
	}{
		{location: "115,277", want: true},
		{location: "0,0", want: true},
		{location: "-1,5", want: true},
		{location: "corrupt", want: false},
		{location: "", want: false},
		{location: "115", want: false},
		{location: "115,", want: false},
		{location: ",277", want: false},
		{location: "a,b", want: false},
		{location: "115,277,3", want: false},
	}
	for _, tc := range tests {
		t.Run(tc.location, func(t *testing.T) {
			assert.Equal(t, tc.want, validLocation(tc.location))
		})
	}
}

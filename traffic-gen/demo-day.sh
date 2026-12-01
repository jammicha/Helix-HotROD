#!/usr/bin/env sh
# Copyright (c) 2026 The Jaeger Authors.
# SPDX-License-Identifier: Apache-2.0
#
# Rotate traffic scenarios so the trace store has a real before and after.
#
# The demo asks "is this slower than it was in the previous window?", which needs
# two windows with different behaviour. One scenario for hours gives one flat
# window. This cycles a calm baseline, a handled-failure scenario, a failing
# scenario and a mixed production day, so a window comparison has signal without
# anyone switching by hand during the demo.
#
# POSIX sh, not bash: the container that runs this has only /bin/sh.
#
# Usage:
#   ./demo-day.sh                     # localhost:8089, fifteen minutes each
#   ./demo-day.sh http://host:8089 300
# Stop with Ctrl-C; it stops every scenario on the way out.

set -eu

BASE="${1:-http://localhost:8089}"
INTERVAL="${2:-900}"
SEQUENCE="baseline flaky_downstream error_storm mixed_load"

cleanup() {
  curl -s -X POST "$BASE/api/stop-all" >/dev/null 2>&1 || true
  printf '\nstopped all scenarios\n'
}
trap cleanup INT TERM

if ! curl -sf "$BASE/api/health" >/dev/null 2>&1; then
  printf 'traffic generator is not reachable at %s\n' "$BASE" >&2
  printf 'start it with: docker compose up -d traffic-gen\n' >&2
  exit 1
fi

printf 'cycling %s every %ss against %s\n' "$SEQUENCE" "$INTERVAL" "$BASE"

while true; do
  for scenario in $SEQUENCE; do
    curl -s -X POST "$BASE/api/stop-all" >/dev/null || true
    if curl -sf -X POST "$BASE/api/scenarios/${scenario}/run" \
      -H 'content-type: application/json' -d '{}' >/dev/null; then
      printf '%s running %s\n' "$(date +%H:%M:%S)" "$scenario"
    else
      printf '%s could not start %s\n' "$(date +%H:%M:%S)" "$scenario" >&2
    fi
    sleep "$INTERVAL"
  done
done

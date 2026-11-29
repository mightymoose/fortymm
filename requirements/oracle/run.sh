#!/usr/bin/env bash
# Verify and compile the specs, then run the explorer over them.
set -euo pipefail
cd /app/requirements
oracle/build-spec.sh
exec uv run --project oracle --locked python oracle/explore.py "$@"

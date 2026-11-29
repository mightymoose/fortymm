#!/usr/bin/env bash
# Verify and compile the specs, then write the core's NextBatch cases from them.
set -euo pipefail
cd /app/requirements
oracle/build-spec.sh
exec uv run --project oracle --locked python oracle/vectors.py "$@"

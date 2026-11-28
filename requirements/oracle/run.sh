#!/usr/bin/env bash
# Compile the verified specs to Python (translate verifies first, and fails on an unproven spec),
# then run the explorer over them.
set -euo pipefail
cd /app/requirements
rm -rf build/oracle
dafny translate py journal/SyncDecisions.dfy --include-runtime --output build/oracle/SyncDecisions
exec uv run --project oracle --locked python oracle/explore.py "$@"

#!/usr/bin/env bash
# Verify every spec, then compile them to Python without verifying again (translate would verify only
# the file it is given, and has deadlocked doing it), then run the explorer over them.
set -euo pipefail
cd /app/requirements
scripts/verify.sh
rm -rf build/oracle
dafny translate py journal/ServerIntake.dfy --no-verify --include-runtime --output build/oracle/Specs
exec uv run --project oracle --locked python oracle/explore.py "$@"

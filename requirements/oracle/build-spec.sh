#!/usr/bin/env bash
# Verify every spec, then compile them to Python in build/oracle without verifying again (translate
# would verify only the file it is given, and has deadlocked doing it).
set -euo pipefail
cd /app/requirements
scripts/verify.sh
rm -rf build/oracle
dafny translate py journal/ServerIntake.dfy identity/AttachEmail.dfy --no-verify --include-runtime --output build/oracle/Specs

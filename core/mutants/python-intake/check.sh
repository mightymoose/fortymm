#!/usr/bin/env bash
# Runs inside the api container (./bin/mise run api:intake-binding-mutants), with the wheels
# build.sh made at /wheels and the core's cases at /opt/fortymm-core/cases. Installs each wheel in
# turn and replays core/vectors/intake.json through it (tests/test_core_intake.py): the unchanged
# binding must give every case its expected outcomes, and each wrong version must differ in at
# least MIN_CAUGHT cases.
set -euo pipefail

MIN_CAUGHT=20

# How many cases the replay finds differing with the wheel in /wheels/$1 installed; 0 when it
# passes. Fails if the replay fails some other way.
differing() {
  local out status=0
  # Inside $(...) set -e does not hold, so a failed install must stop here: otherwise the replay
  # would run against the wheel installed before.
  uv pip install --quiet --no-deps --reinstall /wheels/"$1"/*.whl || return 1
  out=$(pytest -q -p no:cacheprovider tests/test_core_intake.py -k every_case 2>&1) || status=$?
  if [ "$status" -eq 0 ]; then
    echo 0
  elif grep -qE '[0-9]+ cases differ' <<<"$out"; then
    grep -oE '[0-9]+ cases differ' <<<"$out" | head -1 | grep -oE '^[0-9]+'
  else
    echo "$out" >&2
    return 1
  fi
}

failed=()
n=$(differing unchanged)
echo "$n cases differ  unchanged"
[ "$n" -eq 0 ] || failed+=(unchanged)
for dir in /wheels/*/; do
  name=$(basename "$dir")
  [ "$name" = unchanged ] && continue
  n=$(differing "$name")
  echo "$n cases differ  $name"
  [ "$n" -ge "$MIN_CAUGHT" ] || failed+=("$name")
done
if [ "${#failed[@]}" -gt 0 ]; then
  echo "not as required: ${failed[*]}" >&2
  exit 1
fi

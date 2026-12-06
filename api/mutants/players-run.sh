#!/usr/bin/env bash
# Runs inside the api container (./bin/mise run api:players-mutants). Shows that the players
# endpoint's tests catch wrong versions of the endpoint (mutants/players/), each applied alone to a
# copy of the api. The unchanged endpoint must pass every test first.
#
# A .mutant file: a `#` comment line saying what is wrong; a `# file: <path>` line naming the file
# it changes; optionally a `# tests: <tests>` line naming the tests that must catch it
# (tests/v1/test_players.py if left out) and a `# not-caught-by: <tests>` line naming tests that
# must all still pass; then the text between `<<<<` and `====`, which must occur exactly once in
# that file, and its replacement between `====` and `>>>>`. Each must fail at least FLOOR of the
# named tests. Only failures count: a test that errors in setup is not a catch, and fails the run.
set -euo pipefail

SRC=/app/api
WORK=/tmp/api-players-mutant
FLOOR=20
DEFAULT_TESTS=tests/v1/test_players.py

section() { awk -v start="$2" -v stop="$3" '$0 == stop { f = 0 } f { print } $0 == start { f = 1 }' "$1"; }
header() { sed -n "s/^# $2: //p" "$1" | head -n 1; }

fresh_copy() {
  rm -rf "$WORK"
  mkdir -p "$WORK"
  tar -C "$SRC" --exclude=./.venv --exclude=__pycache__ --exclude=.pytest_cache -cf - . \
    | tar -C "$WORK" -xf -
}

# Copies the api to $WORK with $1 applied; fails if its text is not in the file exactly once.
apply() {
  local from to content rest file
  file="$WORK/$(header "$1" file)"
  from=$(section "$1" '<<<<' '====')
  to=$(section "$1" '====' '>>>>')
  fresh_copy
  [ -f "$file" ] || return 1
  content=$(cat "$file")
  rest=${content//"$from"/}
  [ $(( (${#content} - ${#rest}) / ${#from} )) -eq 1 ] || return 1
  printf '%s\n' "${content/"$from"/"$to"}" > "$file"
}

# "<failed> <ran>" for tests $1 in the copy at $WORK, read from pytest's JUnit report. Fails if
# none ran or any errored.
failing() {
  local report="$WORK/report.xml"
  rm -f "$report"
  (cd "$WORK" && pytest -q -p no:cacheprovider --junitxml="$report" "$1" >/dev/null 2>&1) || true
  [ -f "$report" ] || { echo "no report for $1" >&2; return 1; }
  python - "$report" <<'PY'
import sys
import xml.etree.ElementTree as ET

suite = ET.parse(sys.argv[1]).getroot().find("testsuite")
assert suite is not None
ran, failed, errors = (int(suite.get(k, "0")) for k in ("tests", "failures", "errors"))
if ran == 0 or errors:
    sys.exit(f"{ran} ran, {errors} errored")
print(failed, ran)
PY
}

fresh_copy
for tests in "$DEFAULT_TESTS" tests/v1/test_players_steps.py; do
  result=$(failing "$tests")
  read -r n of <<<"$result"
  echo "unchanged: $n of $of failing in $tests"
  [ "$n" -eq 0 ] || { echo "the unchanged endpoint already fails $n of $tests" >&2; exit 1; }
done

failed=()
for mutant in "$SRC"/mutants/players/*.mutant; do
  name=$(basename "$mutant" .mutant)
  what=$(sed -n '1s/^# //p' "$mutant")
  tests=$(header "$mutant" tests)
  tests=${tests:-$DEFAULT_TESTS}
  if ! apply "$mutant" || ! result=$(failing "$tests"); then
    echo "$name: not applied, or the tests did not run cleanly" >&2
    failed+=("$name")
    continue
  fi
  read -r n of <<<"$result"
  echo "$name: $n of $of failing in $tests ($what)"
  if [ "$n" -lt "$FLOOR" ]; then
    echo "$name: caught by fewer than $FLOOR cases" >&2
    failed+=("$name")
  fi
  quiet=$(header "$mutant" not-caught-by)
  if [ -n "$quiet" ]; then
    if ! result=$(failing "$quiet"); then
      echo "$name: $quiet did not run cleanly" >&2
      failed+=("$name")
      continue
    fi
    read -r n of <<<"$result"
    echo "$name: $n of $of failing in $quiet (must be 0)"
    [ "$n" -eq 0 ] || failed+=("$name")
  fi
done

rm -rf "$WORK"
if [ "${#failed[@]}" -gt 0 ]; then
  echo "not as required: ${failed[*]}" >&2
  exit 1
fi
echo "every wrong version of the players endpoint is caught by at least $FLOOR cases"

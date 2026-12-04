#!/usr/bin/env bash
# Runs inside the api container (./bin/mise run api:migration-mutants). Shows that the database
# tests (tests/db) catch wrong versions of the records migration
# (migrations/versions/0001_records.py), each applied alone to a copy of the api. Every run makes
# its own fresh database from the copy's migrations (tests/conftest.py).
# - migration/: each must still migrate a fresh database, and must fail the test its `# expect:`
#   line names (it may fail others too).
# - migration-uncaught/: wrong versions no test catches, each with the reason in its comment.
#   Reported, and an error if one becomes caught, so the list stays true.
# The unchanged migration must pass every test first.
#
# A .mutant file: a `#` comment line saying what is wrong; in migration/, an `# expect: <test>`
# line; then the text between `<<<<` and `====`, which must occur exactly once in the migration,
# and its replacement between `====` and `>>>>`.
set -euo pipefail

SRC=/app/api
WORK=/tmp/api-mutant
MIGRATION=migrations/versions/0001_records.py

section() { awk -v start="$2" -v stop="$3" '$0 == stop { f = 0 } f { print } $0 == start { f = 1 }' "$1"; }

# A fresh copy of the api, without its virtualenv (the image's own stays on PATH).
fresh_copy() {
  rm -rf "$WORK"
  mkdir -p "$WORK"
  tar -C "$SRC" --exclude=./.venv --exclude=__pycache__ --exclude=.pytest_cache -cf - . \
    | tar -C "$WORK" -xf -
}

# Copies the api to $WORK with $1 applied; fails if its text is not in the migration exactly once.
apply() {
  local from to content rest file="$WORK/$MIGRATION"
  from=$(section "$1" '<<<<' '====')
  to=$(section "$1" '====' '>>>>')
  fresh_copy
  content=$(cat "$file")
  rest=${content//"$from"/}
  [ $(( (${#content} - ${#rest}) / ${#from} )) -eq 1 ] || return 1
  printf '%s\n' "${content/"$from"/"$to"}" > "$file"
}

# Whether the copy at $WORK's migrations bring up a new, empty database. A wrong version that
# doesn't would make every test error, which says nothing about the tests.
migrates() {
  (cd "$WORK" && python - <<'PY'
from tests.database import create_database, drop_database, migrate, new_name

name = new_name("test_mutant")
create_database(name)
try:
    migrate(name)
finally:
    drop_database(name)
PY
  ) >/dev/null 2>&1
}

# How many database tests fail (or error) in the copy at $WORK; 0 when they all pass. Their ids go
# to $WORK/failing.txt.
failing() {
  local out summary
  out=$(cd "$WORK" && pytest -q -p no:cacheprovider -rfE tests/db 2>&1) || true
  grep -E '^(FAILED|ERROR) ' <<<"$out" | sed -E 's/ - .*//' > "$WORK/failing.txt" || true
  summary=$(tail -n 1 <<<"$out")
  if ! grep -qE ' (passed|failed|errors?) ' <<<"$summary"; then
    echo "$out" >&2
    return 1
  fi
  local failed errors
  failed=$(grep -oE '[0-9]+ failed' <<<"$summary" | grep -oE '^[0-9]+' || echo 0)
  errors=$(grep -oE '[0-9]+ errors?' <<<"$summary" | grep -oE '^[0-9]+' || echo 0)
  echo $((failed + errors))
}

fresh_copy
n=$(failing)
echo "unchanged: $n failing"
if [ "$n" -ne 0 ]; then
  echo "the unchanged migration already fails $n database tests" >&2
  exit 1
fi

failed=()
echo "== caught"
for mutant in "$SRC"/mutants/migration/*.mutant; do
  name=$(basename "$mutant" .mutant)
  expect=$(sed -n '2s/^# expect: //p' "$mutant")
  if [ -z "$expect" ] || ! apply "$mutant" || ! migrates || ! n=$(failing); then
    echo "$name: no expect line, not applied, does not migrate, or the tests did not run" >&2
    failed+=("$name")
    continue
  fi
  echo "$name: $n failing ($(sed -n '1s/^# //p' "$mutant"))"
  if ! grep -qE "::${expect}(\\[| |\$)" "$WORK/failing.txt"; then
    echo "$name: $expect did not fail" >&2
    failed+=("$name")
  fi
done

echo "== known uncaught"
for mutant in "$SRC"/mutants/migration-uncaught/*.mutant; do
  name=$(basename "$mutant" .mutant)
  if ! apply "$mutant" || ! migrates || ! n=$(failing); then
    echo "$name: not applied, does not migrate, or the tests did not run" >&2
    failed+=("$name")
    continue
  fi
  echo "$name: $n failing ($(sed -n '1s/^# //p' "$mutant"))"
  if [ "$n" -ne 0 ]; then
    echo "$name is caught now: move it to mutants/migration/" >&2
    failed+=("$name")
  fi
done

rm -rf "$WORK"
if [ "${#failed[@]}" -gt 0 ]; then
  echo "not as required: ${failed[*]}" >&2
  exit 1
fi
echo "every wrong version is caught, apart from the known uncaught"

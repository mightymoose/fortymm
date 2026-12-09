#!/usr/bin/env bash
# Runs inside the api container (./bin/mise run api:parcels-mutants, api:pull-mutants). Shows that
# the tests MUTANT_TESTS (paths relative to api/, space-separated) catch wrong versions of the code
# in mutants/MUTANT_GROUP/, each applied alone to a copy of the api, and each by at least MIN_CAUGHT
# failing tests. Every run makes its own fresh databases from the copy's migrations
# (tests/conftest.py), so a wrong version may be of a migration too.
# - MUTANT_GROUP/: each must fail at least MIN_CAUGHT tests.
# - MUTANT_GROUP-uncaught/: wrong versions the tests catch fewer than 20 times (none, or a few),
#   each with the reason in its comment. One caught 20 times or more belongs in MUTANT_GROUP/.
#   Reported, and an error if one becomes caught, so the list stays true.
# The unchanged api must pass every test first.
# With arguments, mutant names (no directory or .mutant), runs only those, and lists the tests
# that catch each.
#
# A .mutant file: a `#` comment line saying what is wrong; a `# file: <path>` line naming the
# file, relative to api/; then one or more blocks, each the text between `<<<<` and `====`, which
# must occur exactly once in the file when the block is applied, and its replacement between
# `====` and `>>>>`.
set -euo pipefail

SRC=/app/api
MIN_CAUGHT=20
JOBS=4
GROUP=${MUTANT_GROUP:?}
TESTS=${MUTANT_TESTS:?}
SHOW=$#

# Copies the api to $2 with mutant $1 applied (no mutant for "-"); fails if a block's text is not in
# the file exactly once.
copy() {
  rm -rf "$2"
  mkdir -p "$2"
  tar -C "$SRC" --exclude=./.venv --exclude=__pycache__ --exclude=.pytest_cache \
    --exclude=.mypy_cache --exclude=.ruff_cache -cf - . | tar -C "$2" -xf -
  [ "$1" = - ] && return 0
  python - "$1" "$2" <<'PY'
import re, sys
from pathlib import Path

mutant, work = Path(sys.argv[1]), Path(sys.argv[2])
text = mutant.read_text()
target = work / re.search(r"^# file: (.+)$", text, re.M).group(1).strip()
content = target.read_text()
blocks = re.findall(r"^<<<<\n(.*?)^====\n(.*?)^>>>>$", text, re.M | re.S)
if not blocks:
    sys.exit(f"{mutant.name}: no blocks")
for old, new in blocks:
    if content.count(old) != 1:
        sys.exit(f"{mutant.name}: a block's text is in {target.name} {content.count(old)} times")
    content = content.replace(old, new)
target.write_text(content)
PY
}

# How many endpoint tests fail (or error) in the copy at $1. Their ids go to $1/failing.txt.
failing() {
  local out summary
  out=$(cd "$1" && pytest -q -p no:cacheprovider -rfE $TESTS 2>&1) || true
  grep -E '^(FAILED|ERROR) ' <<<"$out" | sed -E 's/ - .*//' > "$1/failing.txt" || true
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

# Runs one mutant ($1, in directory kind $2) and writes its verdict line to $3.
judge() {
  local mutant=$1 kind=$2 out=$3 name work n what
  name=$(basename "$mutant" .mutant)
  work=/tmp/api-$GROUP-mutant-$name
  what=$(sed -n '1s/^# //p' "$mutant")
  if ! copy "$mutant" "$work" 2>"$out.err" || ! n=$(failing "$work" 2>>"$out.err"); then
    echo "bad $kind/$name: not applied, or the tests did not run ($(tail -n 1 "$out.err"))" > "$out"
  elif [ "$kind" = "$GROUP" ] && [ "$n" -lt "$MIN_CAUGHT" ]; then
    echo "bad $kind/$name: $n failing, fewer than $MIN_CAUGHT ($what)" > "$out"
  elif [ "$kind" = "$GROUP-uncaught" ] && [ "$n" -ge "$MIN_CAUGHT" ]; then
    echo "bad $kind/$name: $n failing, at least $MIN_CAUGHT; it is caught now: move it to mutants/$GROUP/" > "$out"
  else
    echo "ok $kind/$name: $n failing ($what)" > "$out"
  fi
  if [ "$SHOW" -gt 0 ]; then sed "s|^|  caught by: |" "$work/failing.txt" >> "$out"; fi
  rm -rf "$work"
}
export -f copy failing judge
export SRC MIN_CAUGHT GROUP TESTS SHOW

if ! n=$(copy - /tmp/api-$GROUP-unchanged && failing /tmp/api-$GROUP-unchanged) || [ "$n" -ne 0 ]; then
  echo "the unchanged api already fails ${n:-some} endpoint tests" >&2
  exit 1
fi
rm -rf /tmp/api-$GROUP-unchanged

verdicts=$(mktemp -d)
if [ "$#" -gt 0 ]; then
  for name in "$@"; do
    found=$(find "$SRC"/mutants -path "*/$GROUP*/$name.mutant")
    [ -n "$found" ] || { echo "no mutant named $name" >&2; exit 2; }
    echo "$found"
  done
else
  find "$SRC"/mutants -path "*/$GROUP*/*.mutant"
fi | sort \
  | xargs -P "$JOBS" -I{} bash -c 'judge "$1" "$(basename "$(dirname "$1")")" "$2/$(basename "$1").verdict"' _ {} "$verdicts"
cat "$verdicts"/*.verdict
if grep -q '^bad ' "$verdicts"/*.verdict; then
  echo "not as required" >&2
  exit 1
fi
echo "every wrong version is caught at least $MIN_CAUGHT times, apart from the known uncaught"

#!/usr/bin/env bash
# Runs inside the core container, for core:signature-mutants and core:hello-mutants:
#   bash mutants/caught.sh TEST DIR:FILE...
# Shows how often tests/TEST.rs catches wrong versions of the core: each *.mutant in mutants/DIR/,
# applied alone to FILE of a copy of the core. Every test there that fails reports "N cases differ"
# and lists each case on a `differs:` line; the number of distinct cases listed must be at least
# MIN_CAUGHT, 20 unless the environment sets it.
#
# A .mutant file has the form run.sh describes: a `#` comment line, then the text between `<<<<`
# and `====`, which must occur exactly once in its file, and its replacement between `====` and
# `>>>>`.
set -euo pipefail

MIN_CAUGHT=${MIN_CAUGHT:-20}
SRC=/app/core
[ "$#" -ge 2 ] || { echo "usage: caught.sh TEST DIR:FILE..." >&2; exit 2; }
TEST=$1
shift
WORK=/tmp/core-$TEST-mutant
# Apart from the core service's own build output, so a run leaves core:test's build untouched.
export CARGO_TARGET_DIR=/opt/core-target/$TEST-mutants

section() { awk -v start="$2" -v stop="$3" '$0 == stop { f = 0 } f { print } $0 == start { f = 1 }' "$1"; }

# A fresh copy of the core: cargo goes by file times, so each build starts from new ones.
fresh() { rm -rf "$WORK"; cp -r "$SRC" "$WORK"; }

# Applies mutant $1 to file $2 of the copy; fails if its text is not there exactly once.
apply() {
  local from to content rest file="$WORK/$2"
  from=$(section "$1" '<<<<' '====')
  to=$(section "$1" '====' '>>>>')
  content=$(cat "$file")
  rest=${content//"$from"/}
  [ $(( (${#content} - ${#rest}) / ${#from} )) -eq 1 ] || return 1
  printf '%s\n' "${content/"$from"/"$to"}" > "$file"
}

# The cases tests/TEST.rs finds differing in the copy, summed over its tests; 0 when it
# passes. Fails if it fails some other way: it does not build, or a test fails without counting.
caught() {
  local out status=0 failed counted
  out=$(cd "$WORK" && cargo test --locked --test "$TEST" --no-fail-fast 2>&1) || status=$?
  if [ "$status" -eq 0 ]; then
    echo 0
    return
  fi
  failed=$(grep -cE '^test .* \.\.\. FAILED$' <<<"$out" || true)
  counted=$(grep -cE '[0-9]+ cases differ' <<<"$out" || true)
  if [ "$failed" -eq 0 ] || [ "$failed" -ne "$counted" ]; then
    echo "$out" >&2
    return 1
  fi
  # Distinct cases: a case in two sets (an out-of-range signature is also a published invalid one)
  # counts once.
  grep -E '^differs: ' <<<"$out" | sort -u | wc -l | tr -d ' '
}

fresh
base=$(caught)
if [ "$base" -ne 0 ]; then
  echo "the unchanged core already differs on $base cases" >&2
  exit 1
fi

failed=()
for pair in "$@"; do
  dir=${pair%%:*}
  file=${pair#*:}
  for mutant in "$SRC/mutants/$dir"/*.mutant; do
    name=$dir/$(basename "$mutant" .mutant)
    fresh
    if ! apply "$mutant" "$file" || ! n=$(caught); then
      echo "$name: not applied, or the tests failed without counting" >&2
      failed+=("$name")
      continue
    fi
    echo "$name: $n cases ($(sed -n '1s/^# //p' "$mutant"))"
    [ "$n" -ge "$MIN_CAUGHT" ] || failed+=("$name")
  done
done
rm -rf "$WORK"

if [ ${#failed[@]} -gt 0 ]; then
  echo "caught fewer than $MIN_CAUGHT times, or not run: ${failed[*]}" >&2
  exit 1
fi
echo "every wrong version is caught at least $MIN_CAUGHT times"

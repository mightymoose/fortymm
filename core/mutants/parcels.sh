#!/usr/bin/env bash
# Runs inside the core container (./bin/mise run core:parcel-mutants). Shows how often
# tests/parcels.rs, with the cbor unit tests of rebuilt bodies, catches wrong versions of the
# parcel's byte form: each *.mutant in parcel/ (applied to src/parcel.rs) and parcel-cbor/
# (applied to src/cbor.rs), alone, to a copy of the core. Every test there that fails reports
# "N cases differ" and lists each case on a `differs:` line; the number of distinct cases listed
# must be at least MIN_CAUGHT.
#
# The tests run in the same build as `./bin/mise run core:test`: cargo's test profile, unchanged.
#
# A .mutant file: a `#` comment line saying what is wrong, then one or more replacements, each the
# text between `<<<<` and `====`, which must occur exactly once in its file, and what replaces it,
# between `====` and `>>>>`. A wrong version that must undo two separate checks has two.
set -euo pipefail

MIN_CAUGHT=20
SRC=/app/core
WORK=/tmp/core-parcel-mutant
# Apart from the core service's own build output, so a run leaves core:test's build untouched.
export CARGO_TARGET_DIR=/opt/core-target/parcel-mutants

# The n-th (from 1) replacement's text between $2 and $3 in mutant $1.
section() {
  awk -v start="$2" -v stop="$3" -v n="$4" '
    $0 == "<<<<" { block++ }
    block == n && $0 == stop { f = 0 }
    block == n && f { print }
    block == n && $0 == start { f = 1 }
  ' "$1"
}

# A fresh copy of the core: cargo goes by file times, so each build starts from new ones.
fresh() { rm -rf "$WORK"; cp -r "$SRC" "$WORK"; }

# Applies every replacement in mutant $1 to file $2 of the copy; fails if a text is not there
# exactly once, or the mutant has none.
apply() {
  local from to content rest n count file="$WORK/$2"
  count=$(grep -cx '<<<<' "$1")
  [ "$count" -ge 1 ] || return 1
  for n in $(seq 1 "$count"); do
    from=$(section "$1" '<<<<' '====' "$n")
    to=$(section "$1" '====' '>>>>' "$n")
    content=$(cat "$file")
    rest=${content//"$from"/}
    [ $(( (${#content} - ${#rest}) / ${#from} )) -eq 1 ] || return 1
    printf '%s\n' "${content/"$from"/"$to"}" > "$file"
  done
}

# The cases tests/parcels.rs and the cbor unit tests of rebuilt bodies (src/cbor.rs, `rebuilt_`)
# find differing in the copy, summed over their tests; 0 when they pass. Fails if they fail some
# other way: they do not build, or a test fails without counting.
caught() {
  local out lib status=0 lib_status=0 failed counted
  out=$(cd "$WORK" && cargo test --locked --test parcels --no-fail-fast 2>&1) || status=$?
  lib=$(cd "$WORK" && cargo test --locked --lib --no-fail-fast rebuilt_ 2>&1) || lib_status=$?
  out+=$'\n'"$lib"
  if [ "$status" -eq 0 ] && [ "$lib_status" -eq 0 ]; then
    echo 0
    return
  fi
  failed=$(grep -cE '^test .* \.\.\. FAILED$' <<<"$out" || true)
  counted=$(grep -cE '[0-9]+ cases differ' <<<"$out" || true)
  if [ "$failed" -eq 0 ] || [ "$failed" -ne "$counted" ]; then
    echo "$out" >&2
    return 1
  fi
  grep -E '^differs: ' <<<"$out" | sort -u | wc -l | tr -d ' '
}

fresh
base=$(caught)
if [ "$base" -ne 0 ]; then
  echo "the unchanged core already differs on $base cases" >&2
  exit 1
fi

failed=()
for pair in parcel:src/parcel.rs parcel-cbor:src/cbor.rs; do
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

#!/usr/bin/env bash
# Runs inside the core container (./bin/mise run core:intake-trace-mutants). Shows how often the
# intake tests catch wrong versions of src/intake.rs. Each *.mutant is applied alone to a copy of
# the core.
# - intake/: the TLA+ trace replay (tests/intake_traces.rs) must find at least MIN_CAUGHT posts
#   where it disagrees with the model.
# - intake-cases/: wrong versions the traces cannot show (the limits listed in
#   tests/intake_traces.rs). The Dafny-generated cases (tests/intake_vectors.rs) must find at least
#   MIN_CAUGHT cases where it disagrees with the spec; the posts the replay finds are reported too.
#
# A .mutant file: a `#` comment line saying what is wrong, then the text between `<<<<` and
# `====`, which must occur exactly once in src/intake.rs, and its replacement between `====` and
# `>>>>`.
set -euo pipefail

MIN_CAUGHT=20
SRC=/app/core
WORK=/tmp/core-mutant
# Apart from the core service's own build output, so a run leaves core:test's build untouched.
export CARGO_TARGET_DIR=/opt/core-target/mutants

# How many posts (traces) or cases (cases) the test finds disagreeing in the core at $1; 0 when it
# passes. Fails if the test fails some other way (does not build, a trace is missing).
disagreeing() {
  local dir=$1 test fn pattern out status=0
  case $2 in
    traces) test=intake_traces fn=intake_gives_every_post_the_model_s_outcomes pattern='posts disagree' ;;
    cases) test=intake_vectors fn=intake_matches_the_spec_on_every_case pattern='cases differ' ;;
  esac
  out=$(cd "$dir" && cargo test --locked --test "$test" "$fn" 2>&1) || status=$?
  if [ "$status" -eq 0 ]; then
    echo 0
  elif grep -qE "[0-9]+ $pattern" <<<"$out"; then
    grep -oE "[0-9]+ $pattern" <<<"$out" | head -1 | grep -oE '^[0-9]+'
  else
    echo "$out" >&2
    return 1
  fi
}

section() { awk -v start="$2" -v stop="$3" '$0 == stop { f = 0 } f { print } $0 == start { f = 1 }' "$1"; }

# Copies the core to $WORK with $1 applied; fails if its text is not in src/intake.rs exactly once.
apply() {
  local from to content rest file="$WORK/src/intake.rs"
  from=$(section "$1" '<<<<' '====')
  to=$(section "$1" '====' '>>>>')
  rm -rf "$WORK"
  cp -r "$SRC" "$WORK"
  content=$(cat "$file")
  rest=${content//"$from"/}
  [ $(( (${#content} - ${#rest}) / ${#from} )) -eq 1 ] || return 1
  printf '%s\n' "${content/"$from"/"$to"}" > "$file"
}

# The unchanged core, tested in a fresh copy like every wrong version: cargo goes by file times,
# so the checkout's older src/intake.rs would reuse the last wrong version's build.
rm -rf "$WORK"
cp -r "$SRC" "$WORK"
for set in traces cases; do
  base=$(disagreeing "$WORK" "$set")
  if [ "$base" -ne 0 ]; then
    echo "the unchanged core already disagrees with the $set on $base" >&2
    exit 1
  fi
done

failed=()
echo "== caught by the trace replay (posts)"
for mutant in "$SRC"/mutants/intake/*.mutant; do
  name=$(basename "$mutant" .mutant)
  if ! apply "$mutant" || ! posts=$(disagreeing "$WORK" traces); then
    echo "$name: not applied, or the replay failed without comparing" >&2
    failed+=("$name")
    continue
  fi
  echo "$name: $posts posts ($(sed -n '1s/^# //p' "$mutant"))"
  [ "$posts" -ge "$MIN_CAUGHT" ] || failed+=("$name")
done

echo "== beyond the traces, caught by the Dafny cases (cases; posts for comparison)"
for mutant in "$SRC"/mutants/intake-cases/*.mutant; do
  name=$(basename "$mutant" .mutant)
  if ! apply "$mutant" || ! cases=$(disagreeing "$WORK" cases) || ! posts=$(disagreeing "$WORK" traces); then
    echo "$name: not applied, or a test failed without comparing" >&2
    failed+=("$name")
    continue
  fi
  echo "$name: $cases cases, $posts posts ($(sed -n '1s/^# //p' "$mutant"))"
  [ "$cases" -ge "$MIN_CAUGHT" ] || failed+=("$name")
done
rm -rf "$WORK"

if [ ${#failed[@]} -gt 0 ]; then
  echo "caught fewer than $MIN_CAUGHT times, or not run: ${failed[*]}" >&2
  exit 1
fi
echo "every wrong version is caught at least $MIN_CAUGHT times"

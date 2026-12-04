#!/usr/bin/env bash
# Runs inside the core container (./bin/mise run api:intake-binding-mutants). Builds the Python
# binding's wheel into /wheels/unchanged, then once more for each *.mutant here, applied alone to a
# copy of the core, into /wheels/<mutant name>. check.sh replays the intake cases against each.
#
# A .mutant file: a `#` comment line saying what is wrong, then the text between `<<<<` and
# `====`, which must occur exactly once in bindings/python/src/lib.rs, and its replacement between
# `====` and `>>>>` (the same form as core/mutants/run.sh).
set -euo pipefail

SRC=/app/core
HERE=$SRC/mutants/python-intake
WORK=/tmp/core-binding-mutant
FILE=bindings/python/src/lib.rs
# Apart from the core service's own build output, so a run leaves core:test's build untouched.
export CARGO_TARGET_DIR=/opt/core-target/python-mutants

section() { awk -v start="$2" -v stop="$3" '$0 == stop { f = 0 } f { print } $0 == start { f = 1 }' "$1"; }

# A fresh copy of the core: cargo goes by file times, so each build starts from new ones.
fresh() { rm -rf "$WORK"; cp -r "$SRC" "$WORK"; }

# Applies $1 to the copy; fails if its text is not in lib.rs exactly once.
apply() {
  local from to content rest file="$WORK/$FILE"
  from=$(section "$1" '<<<<' '====')
  to=$(section "$1" '====' '>>>>')
  content=$(cat "$file")
  rest=${content//"$from"/}
  [ $(( (${#content} - ${#rest}) / ${#from} )) -eq 1 ] || return 1
  printf '%s\n' "${content/"$from"/"$to"}" > "$file"
}

build() {
  local out
  out=$(cd "$WORK" && maturin build --locked --manifest-path bindings/python/Cargo.toml --out "/wheels/$1" 2>&1) \
    || { echo "$out" >&2; return 1; }
}

rm -rf /wheels/*
fresh
build unchanged
echo "built unchanged"
for mutant in "$HERE"/*.mutant; do
  name=$(basename "$mutant" .mutant)
  fresh
  apply "$mutant" || { echo "$name: its text is not in $FILE exactly once" >&2; exit 1; }
  build "$name"
  echo "built $name"
done

#!/usr/bin/env bash
# Generate test traces: run TLC in simulation mode on a JournalSim-style config and write each
# trace as JSON to /traces (the tla-traces volume), with counts.json. Every safety property is
# checked on every step. Used by traces.sh (the fixed set) and check.sh (a smoke run).
#   simulate.sh [--num N] [--depth D] [--seed S] [--scratch] [config.cfg]
# Defaults: 100 traces, depth 200, a random seed (printed, so a run can be reproduced).
# Only the old trace-*.json files and counts.json in /traces are removed first.
# --scratch writes to a new empty folder under /tmp in the container instead (check.sh's smoke
# run), so the fixed set stays as it is.
# Stops at the first failure: a bad argument, a config it cannot pin, a TLC error or a
# violated property, or fewer trace files than asked for.
set -euo pipefail

fail() { echo "simulate.sh: $*" >&2; exit 1; }
usage() { echo "usage: simulate.sh [--num N] [--depth D] [--seed S] [--scratch] [config.cfg]" >&2; exit 2; }

num=100 depth=200 seed=$RANDOM$RANDOM scratch=false cfg=JournalSim.cfg
while [ "$#" -gt 0 ]; do
  case "$1" in
    --num) [ "$#" -ge 2 ] || usage; num=$2; shift 2 ;;
    --depth) [ "$#" -ge 2 ] || usage; depth=$2; shift 2 ;;
    --seed) [ "$#" -ge 2 ] || usage; seed=$2; shift 2 ;;
    --scratch) scratch=true; shift ;;
    *.cfg) cfg=$1; shift ;;
    *) usage ;;
  esac
done
for n in "$num" "$depth" "$seed"; do
  case "$n" in ''|*[!0-9]*) fail "--num, --depth and --seed take a whole number, not '$n'" ;; esac
done
[ "$num" -gt 0 ] && [ "$depth" -gt 0 ] || fail "--num and --depth must be at least 1"

here=/app/requirements/tla
cd "$here"
[ -f "$cfg" ] || fail "no such config: $cfg"
spec=$(sed -n 's/^\\\* SPEC: *//p' "$cfg" | head -n1)
[ -n "$spec" ] && [ -f "$spec.tla" ] || fail "$cfg names no spec, or $spec.tla is missing"

if [ "$scratch" = true ]; then
  out=$(mktemp -d /tmp/traces.XXXXXX)
else
  out=/traces
  [ -d "$out" ] && [ ! -L "$out" ] || fail "$out is not the mounted tla-traces volume"
  find "$out" -maxdepth 1 -type f \( -name 'trace-*.json' -o -name counts.json \) -delete
fi

# The trace writer must know the depth and number of traces TLC runs for, and where to write:
# pin them in a copy of the config, and stop if a line is missing.
run_cfg=$(mktemp --suffix=.cfg)
sed -E -e "s/^( *SimDepth = ).*/\1$depth/" -e "s|^( *TraceDir = ).*|\1\"$out\"|" \
  -e "s/^( *SimTraces = ).*/\1$num/" "$cfg" > "$run_cfg"
grep -Eq "^ *SimDepth = $depth\$" "$run_cfg" || fail "$cfg has no 'SimDepth = ' line to pin"
grep -Fq "TraceDir = \"$out\"" "$run_cfg" || fail "$cfg has no 'TraceDir = ' line to pin"
grep -Eq "^ *SimTraces = $num\$" "$run_cfg" || fail "$cfg has no 'SimTraces = ' line to pin"

echo "==> simulating $cfg: $num traces, depth $depth, seed $seed, into $out" >&2
# One worker, so the seed alone determines the traces. -deadlock: a finished state has no
# successor in JournalSim; StopsOnlyWhenDone checks that no other state is stuck.
java -XX:+UseParallelGC -XX:MaxRAMPercentage=75 -Xss16m -cp \
  "$(/app/bin/mise where github:tlaplus/tlaplus)/tla2tools.jar:$(/app/bin/mise where github:tlaplus/CommunityModules)/CommunityModules-deps.jar" \
  tlc2.TLC -simulate "num=$num" -depth "$depth" -seed "$seed" -workers 1 -deadlock \
  -noGenerateSpecTE -config "$run_cfg" -metadir "/tmp/tlc/sim" "$spec.tla"

written=$(find "$out" -maxdepth 1 -type f -name 'trace-*.json' | wc -l)
[ "$written" -eq "$num" ] || fail "asked for $num traces, but $written were written to $out"
[ -f "$out/counts.json" ] || fail "the last trace wrote no counts.json to $out"
echo "<== $written traces in $out (seed $seed)" >&2

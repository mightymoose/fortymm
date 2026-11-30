#!/usr/bin/env bash
# Generate test traces: run TLC in simulation mode on a JournalSim-style config and write each
# trace as JSON to an output folder (cleared first). Every safety property is checked on every
# step.
#   simulate.sh [--num N] [--depth D] [--seed S] [--out DIR] [config.cfg]
# Defaults: 100 traces, depth 200, a random seed (printed, so a run can be reproduced), and
# traces/ for the output (relative to requirements/tla/).
set -euo pipefail

num=100 depth=200 seed=$RANDOM$RANDOM out=traces cfg=JournalSim.cfg
while [ "$#" -gt 0 ]; do
  case "$1" in
    --num) num=$2; shift 2 ;;
    --depth) depth=$2; shift 2 ;;
    --seed) seed=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    *.cfg) cfg=$1; shift ;;
    *) echo "usage: simulate.sh [--num N] [--depth D] [--seed S] [--out DIR] [config.cfg]" >&2; exit 2 ;;
  esac
done

cp="$(/app/bin/mise where github:tlaplus/tlaplus)/tla2tools.jar:$(/app/bin/mise where github:tlaplus/CommunityModules)/CommunityModules-deps.jar"
spec=$(sed -n 's/^\\\* SPEC: *//p' "$cfg" | head -n1)

# The trace writer must know the depth TLC runs to and where to write: pin SimDepth and TraceDir
# in a copy of the config.
case "$out" in /*) ;; *) out="$(pwd)/$out" ;; esac
# The folder is cleared, so only folders under requirements/tla/ or /tmp/ are accepted.
case "$out" in
  /app/requirements/tla/?*|/tmp/?*) ;;
  *) echo "simulate.sh: --out must be under requirements/tla/ or /tmp/: $out" >&2; exit 2 ;;
esac
run_cfg=$(mktemp --suffix=.cfg)
sed -E -e "s/^( *SimDepth = ).*/\1$depth/" -e "s|^( *TraceDir = ).*|\1\"$out\"|" "$cfg" > "$run_cfg"

rm -rf "$out" && mkdir -p "$out"
echo "==> simulating $cfg: $num traces, depth $depth, seed $seed" >&2
# One worker, so the seed alone determines the traces. -deadlock: a finished state has no
# successor in JournalSim; StopsOnlyWhenDone checks that no other state is stuck.
java -XX:+UseParallelGC -XX:MaxRAMPercentage=75 -Xss16m -cp "$cp" tlc2.TLC \
  -simulate "num=$num" -depth "$depth" -seed "$seed" -workers 1 -deadlock -noGenerateSpecTE \
  -config "$run_cfg" -metadir "/tmp/tlc/sim" "$spec.tla"
echo "<== $(find "$out" -name '*.json' | wc -l) traces in $out (seed $seed)" >&2

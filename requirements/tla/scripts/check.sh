#!/usr/bin/env bash
# Model-check the given .cfg files with TLC, or every *.cfg here when none are given.
#
# Each .cfg states, in its header comments, which spec it checks and what TLC must report:
#   \* SPEC: Journal
#   \* EXPECT: pass                      TLC finds no error
#   \* EXPECT: violation <Name>          TLC must report that invariant or property violated
#                                        (a witness, or a counterexample the config exists to show)
#   \* EXPECT: simulate                  a JournalSim-style config: a short simulation smoke run
# A config passes only when TLC's result matches its EXPECT line. TLC's output is printed in full.
set -euo pipefail

cp="$(/app/bin/mise where github:tlaplus/tlaplus)/tla2tools.jar:$(/app/bin/mise where github:tlaplus/CommunityModules)/CommunityModules-deps.jar"

if [ "$#" -eq 0 ]; then
  mapfile -t cfgs < <(find . -maxdepth 1 -name '*.cfg' | sort)
else
  cfgs=("$@")
fi
if [ "${#cfgs[@]}" -eq 0 ]; then
  echo "No .cfg files found in requirements/tla/" >&2
  exit 1
fi

failed=()
for cfg in "${cfgs[@]}"; do
  spec=$(sed -n 's/^\\\* SPEC: *//p' "$cfg" | head -n1)
  expect=$(sed -n 's/^\\\* EXPECT: *//p' "$cfg" | head -n1)
  if [ -z "$spec" ] || [ -z "$expect" ]; then
    echo "$cfg: needs '\\* SPEC:' and '\\* EXPECT:' header lines" >&2
    failed+=("$cfg")
    continue
  fi

  echo "==> $cfg ($spec.tla, expect: $expect)" >&2
  log=$(mktemp)
  status=0
  if [ "$expect" = simulate ]; then
    # A smoke run with a fixed seed: traces still generate and no property fails. It writes to
    # a scratch folder in the container, so it leaves the committed traces alone.
    "$(dirname "$0")/simulate.sh" --num 20 --seed 1 --scratch "$cfg" 2>&1 | tee "$log" || status=$?
  else
    # -metadir keeps TLC's states/ out of the mounted source tree. -lncheck final checks
    # liveness once, on the whole state graph, instead of again and again as it grows.
    java -XX:+UseParallelGC -XX:MaxRAMPercentage=75 -Xss16m -cp "$cp" tlc2.TLC \
      -config "$cfg" -workers auto -lncheck final -noGenerateSpecTE -cleanup -metadir "/tmp/tlc/$(basename "$cfg" .cfg)" \
      "$spec.tla" 2>&1 | tee "$log" || status=$?
  fi

  case "$expect" in
    simulate)
      if [ "$status" -eq 0 ] && ! grep -q "^Error" "$log"; then
        echo "<== $cfg: PASS (simulation smoke run: no property violated)" >&2
      else
        echo "<== $cfg: FAIL (simulation reported an error)" >&2
        failed+=("$cfg")
      fi
      ;;
    pass)
      if [ "$status" -eq 0 ] && grep -q 'Model checking completed. No error has been found.' "$log"; then
        echo "<== $cfg: PASS (no error found, as expected)" >&2
      else
        echo "<== $cfg: FAIL (expected no error)" >&2
        failed+=("$cfg")
      fi
      ;;
    violation\ *)
      name=${expect#violation }
      if grep -Eq "(Invariant|Property|Temporal property|Action property) $name (is|was) violated" "$log" \
         || grep -Eq "Error: The (temporal|action) property $name is violated|Error: Action property $name of" "$log"; then
        echo "<== $cfg: PASS (TLC found the expected violation of $name; trace above)" >&2
      else
        echo "<== $cfg: FAIL (expected TLC to report $name violated)" >&2
        failed+=("$cfg")
      fi
      ;;
    *)
      echo "$cfg: unknown EXPECT '$expect'" >&2
      failed+=("$cfg")
      ;;
  esac
  rm -f "$log"
done

if [ "${#failed[@]}" -gt 0 ]; then
  echo "Failed: ${failed[*]}" >&2
  exit 1
fi
echo "All ${#cfgs[@]} TLC configs matched their expectations." >&2

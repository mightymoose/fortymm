#!/usr/bin/env bash
# Show that each check can fail: run every wrong version of the spec in mutants/ (or the
# .mutant files given) and require the config it names to catch it.
#
# A .mutant file:
#   # What the wrong version does, in a sentence or two.
#   TARGET: JournalRestoreScore.cfg       the config that must catch it
#   EXPECT: violation <Name>              TLC must report <Name> violated (the run checks <Name>
#                                         alone, with the target's constants), or
#   EXPECT: pass                          for a target that expects a violation: the wrong
#                                         version makes that violation go away, so the target
#                                         would report it, or
#   EXPECT: deadlock                      TLC must report a deadlock (the target's deadlock check,
#                                         run with none of its properties)
#   REPLACE: <text in Journal.tla>        exact text, found exactly once; ⏎ stands for a line
#                                         break; the pair may repeat
#   WITH: <its replacement>
# The wrong version runs on a copy of the specs in /tmp; the source tree is never changed.
# A simulation target (EXPECT: simulate) runs 200 traces with seed 1 instead of a full check.
set -euo pipefail

cp="$(/app/bin/mise where github:tlaplus/tlaplus)/tla2tools.jar:$(/app/bin/mise where github:tlaplus/CommunityModules)/CommunityModules-deps.jar"
here=/app/requirements/tla
cd "$here"

if [ "$#" -eq 0 ]; then
  mapfile -t mutants < <(find mutants -maxdepth 1 -name '*.mutant' | sort)
else
  mutants=("$@")
fi
[ "${#mutants[@]}" -gt 0 ] || { echo "No .mutant files found in requirements/tla/mutants/" >&2; exit 1; }

field() { sed -n "s/^$1: //p" "$2"; }

failed=()
for m in "${mutants[@]}"; do
  target=$(field TARGET "$m" | head -n1)
  expect=$(field EXPECT "$m" | head -n1)
  mapfile -t olds < <(field REPLACE "$m")
  mapfile -t news < <(field WITH "$m")
  if [ -z "$target" ] || [ ! -f "$target" ] || [ -z "$expect" ] || [ "${#olds[@]}" -eq 0 ] \
     || [ "${#olds[@]}" -ne "${#news[@]}" ]; then
    echo "<== $m: FAIL (needs TARGET (an existing config), EXPECT, and REPLACE/WITH pairs)" >&2
    failed+=("$m"); continue
  fi
  spec=$(sed -n 's/^\\\* SPEC: *//p' "$target" | head -n1)
  target_expect=$(sed -n 's/^\\\* EXPECT: *//p' "$target" | head -n1)

  # The wrong version: a copy of every module, with Journal.tla changed.
  dir=$(mktemp -d /tmp/mutant.XXXXXX)
  cp ./*.tla "$dir/"
  text=$(cat Journal.tla)
  bad=""
  for i in "${!olds[@]}"; do
    old=${olds[$i]//⏎/$'\n'} new=${news[$i]//⏎/$'\n'}
    rest=${text//"$old"/}
    count=$(( (${#text} - ${#rest}) / ${#old} ))
    if [ "$count" -ne 1 ]; then bad="REPLACE text found $count times, not once: $old"; break; fi
    text=${text/"$old"/"$new"}
  done
  if [ -n "$bad" ]; then
    echo "<== $m: FAIL ($bad)" >&2
    failed+=("$m"); rm -rf "$dir"; continue
  fi
  printf '%s\n' "$text" > "$dir/Journal.tla"

  # The config: the target's, checking only the named property (in the section it is in there).
  cfg="$dir/run.cfg"
  case "$expect" in
    violation\ *)
      name=${expect#violation }
      section=$(awk -v n="$name" '
        /^(INVARIANT|INVARIANTS)$/ { s = "INVARIANT"; next }
        /^(PROPERTY|PROPERTIES)$/ { s = "PROPERTY"; next }
        /^[A-Z_]+( |$)/ { s = "" }
        s != "" && $1 == n { print s; exit }' "$target")
      if [ -z "$section" ]; then
        echo "<== $m: FAIL ($target does not check $name)" >&2
        failed+=("$m"); rm -rf "$dir"; continue
      fi
      awk '
        /^(INVARIANT|INVARIANTS|PROPERTY|PROPERTIES)$/ { skip = 1; next }
        /^[A-Z_]+( |$)/ { skip = 0 }
        !skip' "$target" > "$cfg"
      printf '%s\n    %s\n' "$section" "$name" >> "$cfg"
      ;;
    pass) cp "$target" "$cfg" ;;
    deadlock)
      awk '
        /^(INVARIANT|INVARIANTS|PROPERTY|PROPERTIES)$/ { skip = 1; next }
        /^[A-Z_]+( |$)/ { skip = 0 }
        !skip' "$target" > "$cfg"
      ;;
    *) echo "<== $m: FAIL (unknown EXPECT '$expect')" >&2; failed+=("$m"); rm -rf "$dir"; continue ;;
  esac
  if [ "$target_expect" = simulate ]; then
    sed -i -E 's|^( *TraceDir = ).*|\1"'"$dir"'/traces"|' "$cfg"
    sed -i '/^    TraceWritten$/d' "$cfg"
  fi

  echo "==> $m: $target with the wrong version, expect: $expect" >&2
  log=$(mktemp)
  # -deadlock turns deadlock checking off, so the run is about the named property alone.
  flags=(-deadlock)
  [ "$expect" = deadlock ] && flags=()
  if [ "$target_expect" = simulate ]; then
    flags+=(-simulate num=200 -depth 200 -seed 1 -workers 1)
  else
    flags+=(-workers auto)
  fi
  (cd "$dir" && java -XX:+UseParallelGC -XX:MaxRAMPercentage=75 -Xss16m -cp "$cp" tlc2.TLC \
     "${flags[@]}" -noGenerateSpecTE -cleanup -metadir "$dir/states" -config run.cfg "$spec.tla") \
     > "$log" 2>&1 || true
  grep -E "^(Error|Model checking completed|[0-9]+ states generated|Finished in|The number of states generated)" "$log" >&2 || true
  steps=$(grep -cE '^State [0-9]+:' "$log" || true)

  case "$expect" in
    violation\ *)
      if grep -Eq "(Invariant|Property|Temporal property|Action property) $name (is|was) violated" "$log" \
         || grep -Eq "Error: The (temporal|action) property $name is violated|Error: Action property $name of" "$log"; then
        echo "<== $m: CAUGHT ($target reports $name violated, in a trace of $steps states)" >&2
      else
        echo "<== $m: FAIL ($target did not report $name violated)" >&2
        tail -n 30 "$log" >&2
        failed+=("$m")
      fi
      ;;
    deadlock)
      if grep -q "^Error: Deadlock reached." "$log"; then
        echo "<== $m: CAUGHT ($target reports a deadlock, in a trace of $steps states)" >&2
      else
        echo "<== $m: FAIL ($target did not report a deadlock)" >&2
        tail -n 30 "$log" >&2
        failed+=("$m")
      fi
      ;;
    pass)
      if grep -q 'Model checking completed. No error has been found.' "$log"; then
        echo "<== $m: CAUGHT ($target expects '$target_expect', and with this version gets none)" >&2
      else
        echo "<== $m: FAIL (expected no error with the wrong version)" >&2
        tail -n 30 "$log" >&2
        failed+=("$m")
      fi
      ;;
  esac
  rm -rf "$dir" "$log"
done

if [ "${#failed[@]}" -gt 0 ]; then
  echo "Not caught: ${failed[*]}" >&2
  exit 1
fi
echo "All ${#mutants[@]} wrong versions were caught." >&2

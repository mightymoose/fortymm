#!/usr/bin/env bash
# Show that the Dafny proofs can fail: verify every wrong version in identity/mutants/ (or the
# .mutant files given, relative to requirements/) and require each to fail to prove, with at least
# one verification error. A wrong version that does not parse or resolve counts as not caught.
#
# A .mutant file: a `#` comment line saying what is wrong, then the text between `<<<<` and `====`,
# which must occur exactly once in the spec, and its replacement between `====` and `>>>>`. An
# optional `TARGET: <file>` line names the spec, relative to requirements/; the default is
# identity/AttachEmail.dfy. Each runs on a copy in /tmp; the source tree is never changed.
set -euo pipefail
cd /app/requirements

if [ "$#" -eq 0 ]; then
  mapfile -t mutants < <(find identity/mutants -maxdepth 1 -name '*.mutant' | sort)
else
  mutants=("$@")
fi
[ "${#mutants[@]}" -gt 0 ] || { echo "No .mutant files found in requirements/identity/mutants/" >&2; exit 1; }

section() { awk -v start="$2" -v stop="$3" '$0 == stop { f = 0 } f { print } $0 == start { f = 1 }' "$1"; }

failed=()
for m in "${mutants[@]}"; do
  target=$(sed -n 's/^TARGET: //p' "$m" | head -n1)
  target=${target:-identity/AttachEmail.dfy}
  from=$(section "$m" '<<<<' '====')
  to=$(section "$m" '====' '>>>>')
  dir=$(mktemp -d /tmp/dafny-mutant.XXXXXX)
  cp -r journal identity "$dir/"
  content=$(cat "$target")
  rest=${content//"$from"/}
  count=$(( ${#from} == 0 ? 0 : (${#content} - ${#rest}) / ${#from} ))
  if [ "$count" -ne 1 ]; then
    echo "<== $m: FAIL (its text is found $count times in $target, not once)" >&2
    failed+=("$m"); rm -rf "$dir"; continue
  fi
  printf '%s\n' "${content/"$from"/"$to"}" > "$dir/$target"
  out=$(cd "$dir" && timeout 900 dafny verify --cores 1 --verification-time-limit 120 "$target" 2>&1) || true
  summary=$(grep -E 'verifier finished with' <<<"$out" || true)
  errors=$(grep -oE "[0-9]+ errors?" <<<"$summary" | grep -oE "^[0-9]+" || echo 0)
  timeouts=$(grep -oE "[0-9]+ time outs?" <<<"$summary" | grep -oE "^[0-9]+" || echo 0)
  if grep -qE 'parse errors|resolution/type errors' <<<"$out"; then
    echo "<== $m: FAIL (does not parse or resolve)" >&2
    grep -E 'Error' <<<"$out" | head -5 >&2
    failed+=("$m")
  elif [ "$errors" -gt 0 ] || [ "$timeouts" -gt 0 ]; then
    echo "<== $m: CAUGHT ($errors errors, $timeouts time outs: $(sed -n 's/^# //p' "$m" | head -n1))" >&2
  else
    echo "<== $m: FAIL (it verifies: ${summary:-no summary})" >&2
    failed+=("$m")
  fi
  rm -rf "$dir"
done

if [ "${#failed[@]}" -gt 0 ]; then
  echo "Not caught: ${failed[*]}" >&2
  exit 1
fi
echo "All ${#mutants[@]} wrong versions failed to prove." >&2

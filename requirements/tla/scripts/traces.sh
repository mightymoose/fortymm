#!/usr/bin/env bash
# The fixed trace set every test uses: 5,000 traces of JournalSim.cfg, seed 42, depth 200, in
# /traces (the tla-traces volume), with counts.json and MANIFEST.json. No arguments.
#
# The traces are a function of the inputs listed in MANIFEST.json: Journal.tla, JournalSim.tla,
# JournalSim.cfg, JournalSim.floors, this script and simulate.sh, the settings, and the TLC, CommunityModules and
# Java versions. If MANIFEST.json matches the inputs and the traces on disk, nothing is run.
# Otherwise the set is written again (about 2 minutes), and the run fails if a property is
# violated or any count in counts.json is below its floor in JournalSim.floors.
set -euo pipefail

[ "$#" -eq 0 ] || { echo "traces.sh takes no arguments" >&2; exit 2; }
num=5000 seed=42 depth=200
cd /app/requirements/tla
out=/traces
[ -d "$out" ] && [ ! -L "$out" ] || { echo "traces.sh: $out is not the mounted tla-traces volume" >&2; exit 1; }

tlc_jar="$(/app/bin/mise where github:tlaplus/tlaplus)/tla2tools.jar"
cm_jar="$(/app/bin/mise where github:tlaplus/CommunityModules)/CommunityModules-deps.jar"
sha() { sha256sum "$1" | cut -d' ' -f1; }
java_version=$(java -version 2>&1 | head -n1 | tr -d '"')

# Everything the traces depend on, one line each, in a fixed order.
inputs=$(cat <<EOF
settings num=$num seed=$seed depth=$depth
file Journal.tla $(sha Journal.tla)
file JournalSim.tla $(sha JournalSim.tla)
file JournalSim.cfg $(sha JournalSim.cfg)
file JournalSim.floors $(sha JournalSim.floors)
file scripts/simulate.sh $(sha scripts/simulate.sh)
file scripts/traces.sh $(sha scripts/traces.sh)
tool tlc $(basename "$(dirname "$tlc_jar")") $(sha "$tlc_jar")
tool communityModules $(basename "$(dirname "$cm_jar")") $(sha "$cm_jar")
tool java $java_version
EOF
)
fingerprint=$(printf '%s\n' "$inputs" | sha256sum | cut -d' ' -f1)
# One hash over every trace file and counts.json, in name order.
set_hash() { (cd "$out" && find . -maxdepth 1 -type f \( -name 'trace-*.json' -o -name counts.json \) \
               -printf '%f\n' | sort | xargs sha256sum | sha256sum | cut -d' ' -f1); }

if [ -f "$out/MANIFEST.json" ] \
   && grep -q "\"fingerprint\": \"$fingerprint\"" "$out/MANIFEST.json" \
   && grep -q "\"sha256\": \"$(set_hash)\"" "$out/MANIFEST.json"; then
  echo "<== $num traces in $out are up to date (fingerprint $fingerprint)" >&2
  exit 0
fi

# A run that stops part way must not leave a manifest that vouches for a partial set.
rm -f "$out/MANIFEST.json"
"$(dirname "$0")/simulate.sh" --num "$num" --depth "$depth" --seed "$seed" JournalSim.cfg

# The floors: every count in JournalSim.floors must be in counts.json, at least that high.
below=$(tr -d '{}"' < "$out/counts.json" | tr ',:' '\n ' | awk -v num="$num" '
  NR == FNR { c[$1] = $2; next }
  /^#/ || NF < 2 { next }
  {
    floor = ($2 == "all") ? num : $2
    if (!($1 in c)) { printf "  %s: not counted (floor %s)\n", $1, floor; next }
    if (c[$1] + 0 < floor + 0) printf "  %s: %s, below its floor %s\n", $1, c[$1], floor
  }' - JournalSim.floors)
if [ -n "$below" ]; then
  echo "traces.sh: counts below their floors (JournalSim.floors), so the set is not vouched for:" >&2
  echo "$below" >&2
  exit 1
fi
echo "<== every count is at or above its floor in JournalSim.floors" >&2

json_lines() { # "key value" lines -> JSON object members
  awk 'BEGIN { first = 1 } { k = $1; $1 = ""; sub(/^ /, ""); printf "%s    \"%s\": \"%s\"", (first ? "" : ",\n"), k, $0; first = 0 }'
}
{
  echo "{"
  echo "  \"fingerprint\": \"$fingerprint\","
  echo "  \"settings\": {\"num\": $num, \"seed\": $seed, \"depth\": $depth},"
  echo "  \"inputs\": {"
  printf '%s\n' "$inputs" | awk '$1 == "file" { print $2, $3 }' | json_lines; echo
  echo "  },"
  echo "  \"tools\": {"
  printf '%s\n' "$inputs" | awk '$1 == "tool" { $1 = ""; sub(/^ /, ""); print }' | json_lines; echo
  echo "  },"
  echo "  \"traces\": {\"count\": $num, \"files\": \"trace-1.json .. trace-$num.json, counts.json\", \"sha256\": \"$(set_hash)\"},"
  echo "  \"counts\": $(cat "$out/counts.json")"
  echo "}"
} > "$out/MANIFEST.json"
echo "<== $num traces in $out, fingerprint $fingerprint" >&2

#!/usr/bin/env bash
# Runs inside the web-client container, for web-client:journal-mutants:
#   bash mutants/run.sh FILE:MUTANT...
# Shows how often the journal's tests (the Vitest `journal` project: src/journal/*.test.ts, the
# trace replay included) catch wrong versions of the journal: each MUTANT applied alone to FILE
# (a path under the web client) of a copy of the web client. The unchanged copy must fail no test,
# and each wrong version must fail at least MIN_CAUGHT tests. The browser tests are not run here.
#
# A .mutant file is a `#` comment line, then one or more hunks: the text between `<<<<` and `====`,
# which must occur exactly once in FILE, and its replacement between `====` and `>>>>`. Hunks are
# applied in order, each to the file as the ones before it left it.
set -euo pipefail

MIN_CAUGHT=20
SRC=/app/web-client
WORK=/tmp/web-client-mutant
RESULT=/tmp/web-client-mutant.json
[ "$#" -ge 1 ] || { echo "usage: run.sh FILE:MUTANT..." >&2; exit 2; }

# The lines between `start` and `stop` in hunk $4 (from 1) of file $1.
section() {
  awk -v start="$2" -v stop="$3" -v want="$4" '
    $0 == "<<<<" { hunk++ }
    $0 == stop { f = 0 }
    f && hunk == want { print }
    $0 == start { f = 1 }
  ' "$1"
}

# A fresh copy of the web client, sharing the image's node_modules.
fresh() {
  rm -rf "$WORK"
  mkdir -p "$WORK"
  (cd "$SRC" && tar --exclude=./node_modules --exclude=./playwright-report --exclude=./test-results -cf - .) | (cd "$WORK" && tar -xf -)
  ln -s "$SRC/node_modules" "$WORK/node_modules"
}

# Applies each hunk of mutant $1 to file $2 of the copy; fails if a hunk's text is not there
# exactly once.
apply() {
  local from to content rest hunk hunks file="$WORK/$2"
  hunks=$(grep -c '^<<<<$' "$1")
  for hunk in $(seq 1 "$hunks"); do
    from=$(section "$1" '<<<<' '====' "$hunk")
    to=$(section "$1" '====' '>>>>' "$hunk")
    content=$(cat "$file")
    rest=${content//"$from"/}
    [ $(( (${#content} - ${#rest}) / ${#from} )) -eq 1 ] || return 1
    printf '%s\n' "${content/"$from"/"$to"}" > "$file"
  done
}

# How many of the journal's tests fail in the copy. Fails if no test ran at all.
failing() {
  rm -f "$RESULT"
  (cd "$WORK" && npx vitest run --project journal --reporter=json --outputFile="$RESULT" >/dev/null 2>&1) || true
  node -e '
    const r = require(process.argv[1])
    if (r.numTotalTests === 0) { console.error("no tests ran"); process.exit(1) }
    console.log(r.numFailedTests)
  ' "$RESULT"
}

# The failing tests of the last run, counted by the group (outermost describe) each is in.
by_group() {
  node -e '
    const r = require(process.argv[1])
    const groups = new Map()
    for (const file of r.testResults)
      for (const t of file.assertionResults)
        if (t.status === "failed") {
          const g = t.ancestorTitles[0] ?? t.title
          groups.set(g, (groups.get(g) ?? 0) + 1)
        }
    for (const [g, count] of groups) console.log(`    ${count}  ${g}`)
  ' "$RESULT"
}

fresh
unchanged=$(failing)
echo "unchanged: $unchanged failing"
status=0
[ "$unchanged" -eq 0 ] || { echo "the unchanged journal must fail no test" >&2; status=1; }

for spec in "$@"; do
  file=${spec%%:*}
  mutant=${spec#*:}
  fresh
  if ! apply "$mutant" "$file"; then
    echo "$(basename "$mutant"): its text is not in $file exactly once" >&2
    status=1
    continue
  fi
  caught=$(failing)
  verdict=caught
  [ "$caught" -ge "$MIN_CAUGHT" ] || { verdict="NOT CAUGHT ENOUGH (fewer than $MIN_CAUGHT)"; status=1; }
  echo "$(basename "$(dirname "$mutant")")/$(basename "$mutant" .mutant): $caught failing, $verdict"
  by_group
done
rm -rf "$WORK"
exit $status

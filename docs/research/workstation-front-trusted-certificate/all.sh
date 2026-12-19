#!/usr/bin/env bash
# all.sh -- every script of the rig, in order, from nothing: both containers are made afresh
# (new authorities, new leaves, new stores, a new cell), each script runs once, and what each saved
# is copied to results/. A failing script does not stop the rest; results/run-order.txt says how
# each ended. Build the image first (build.sh). Remove everything afterwards with down.sh.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here"
rm -rf results && mkdir results
./up.sh trusted
./up.sh untrusted
order=results/run-order.txt
: > "$order"
step() { # label, then the command
  local label="$1"; shift
  echo "===== $label"
  "$@" > "results/.last.out" 2>&1
  local code=$?
  grep -E '^(== |  [A-Za-z0-9 ].*: (ran|FAILED|same|DIFFERS|NOT COMPARED)|no phase failed|FAILED|search: |check-results|   pattern|log front-| +[0-9]+  (searched|not searched))' results/.last.out | grep -v 'profile directory' | cut -c1-400
  echo "$label: exit $code; $(grep -c 'FAILED' results/.last.out) line(s) saying FAILED" >> "$order"
}
step "versions.mjs" ./run.sh versions.mjs
step "notrust.mjs (container ft1899-notrust)" ./run.sh -c ft1899-notrust notrust.mjs
step "tlshop.mjs" ./run.sh tlshop.mjs
step "flow.mjs (hosts-file line, the dev server's default logging)" ./run.sh flow.mjs
RIG_LABEL=flow-debug RIG_FRONT_DEBUG='vite:*' step "flow.mjs (hosts-file line, DEBUG=vite:*)" ./run.sh flow.mjs
RIG_LABEL=flow-proxy RIG_POINT=proxy step "flow.mjs (browser proxy setting)" ./run.sh flow.mjs
RIG_LABEL=flow-rules RIG_POINT=rules step "flow.mjs (Chromium's resolver rule)" ./run.sh flow.mjs
step "control.mjs" ./run.sh control.mjs
step "compare.mjs" ./run.sh compare.mjs
step "hsts.mjs" ./run.sh hsts.mjs
step "written.mjs" ./run.sh written.mjs
rm -f results/.last.out
step "check-results.sh" ./check-results.sh
rm -f results/.last.out
cat "$order"

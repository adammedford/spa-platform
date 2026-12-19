#!/usr/bin/env bash
# run.sh [-c <container>] <script.mjs> [args...] -- copy the rig's current files into the container,
# run one script there, and copy what it saved under /rig/run/results back to results/ beside this
# file. Environment variables whose names start with RIG_ are passed through.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
name=ft1899
if [ "${1:-}" = "-c" ]; then name="$2"; shift 2; fi
envs=()
for pair in $(env | grep '^RIG_' || true); do envs+=(-e "$pair"); done
docker exec "$name" bash /rigsrc/sync.sh
docker exec ${envs[@]+"${envs[@]}"} -w /rig "$name" node "$@"
code=$?
mkdir -p "$here/results"
docker cp "$name":/rig/run/results/. "$here/results/" >/dev/null
exit $code

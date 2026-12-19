#!/usr/bin/env bash
# up.sh [trusted|untrusted] -- start the rig's container on its own Docker network and run entry.sh
# in it. No port is published on the workstation. `trusted` (default) is the container every script
# but notrust.mjs runs in: ft1899. `untrusted` is ft1899-notrust: the same image and certificates
# made afresh, no store written and no cell.
#
# The two --add-host lines are the container's own hosts file: the app's host at 127.0.0.1, where
# the front listens on the registry host's own port 8443, and a name for the cell's load-balancer
# stand-in at 127.0.0.2, which the cell's certificate does not name.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
kind="${1:-trusted}"
docker network inspect front-trust-1899 >/dev/null 2>&1 || docker network create front-trust-1899 >/dev/null
if [ "$kind" = trusted ]; then name=ft1899; trust=1; cell=1; else name=ft1899-notrust; trust=0; cell=0; fi
docker rm -f "$name" >/dev/null 2>&1 || true
docker run -d --name "$name" --network front-trust-1899 --init --shm-size=1g \
  --add-host app1.spa-poc.test:127.0.0.1 --add-host cell.rig.internal:127.0.0.2 \
  -v "$here":/rigsrc:ro front-trust-1899:1 sleep infinity >/dev/null
docker exec -e RIG_TRUST="$trust" -e RIG_CELL="$cell" "$name" bash /rigsrc/entry.sh

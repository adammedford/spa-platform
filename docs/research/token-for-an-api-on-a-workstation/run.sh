#!/usr/bin/env bash
# The rig's driver. Run from the repository root:
#
#     docs/research/token-for-an-api-on-a-workstation/run.sh
#
# Three containers share one network namespace, on an internal Docker network with no route out
# of it, and publish no port to the host:
#   - the stand-in issuer (Keycloak, pinned by digest below);
#   - fixtures/MockApi, built from this checkout by its own Dockerfile, which binds 127.0.0.1 and
#     so can be reached only from inside its own namespace;
#   - rig.py in a Python image, which is the "workstation": it signs in, mints tokens and sends
#     the gateway's request by hand over a socket.
# No gateway runs. Every password and the app client's secret are generated here, live in shell
# variables and container environments for the length of the run, and are written nowhere.
# Everything the run starts (the containers and the network) is removed at exit, by id.
# The two images it needs (the issuer's and python:3.12-slim) must already be present or be
# pulled by Docker on first use; the mock API's image is built here.
set -euo pipefail

ISSUER_IMAGE="quay.io/keycloak/keycloak:26.8.3@sha256:d4b6ba7b426d96b94d4b47d631d6eaa435c86a4857785491522aec92c51bc222"
RIG_IMAGE="python:3.12-slim"
API_IMAGE="research-1885-mockapi:probe"
ISSUER_URL="http://127.0.0.1:8080/realms/workstation"
HERE="$(cd "$(dirname "$0")" && pwd)"

ADMIN_PASSWORD="$(openssl rand -hex 24)"
USER_PASSWORD="$(openssl rand -hex 24)"
APP_CLIENT_SECRET="$(openssl rand -hex 24)"

started=()
network=""
stop_all() {
  for id in "${started[@]:-}"; do
    [ -n "$id" ] && docker rm -f "$id" >/dev/null 2>&1 || true
  done
  [ -n "$network" ] && docker network rm "$network" >/dev/null 2>&1 || true
}
trap stop_all EXIT

docker build -q -f fixtures/MockApi/Dockerfile -t "$API_IMAGE" . >/dev/null

# An internal network: Docker gives it no route to the host's networks or beyond, so nothing in
# the shared namespace can reach anything but the two other containers. The image is built first,
# on the builder's own network, because the build restores packages.
network="$(docker network create --internal "r1885-$$")"
echo "run: internal network created (no route out of it)"

issuer="$(docker run -d --network "$network" \
  -e KC_BOOTSTRAP_ADMIN_USERNAME=rig-admin -e KC_BOOTSTRAP_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
  -e KC_HTTP_ACCESS_LOG_ENABLED=true -e KC_HTTP_ACCESS_LOG_PATTERN=combined \
  "$ISSUER_IMAGE" start-dev)"
started+=("$issuer")
echo "run: issuer container started from $ISSUER_IMAGE"

rig() {
  docker run --rm --network "container:$issuer" -v "$HERE:/rig:ro" \
    -e RIG_ADMIN_USER=rig-admin -e RIG_ADMIN_PASSWORD="$ADMIN_PASSWORD" \
    -e RIG_USER_PASSWORD="$USER_PASSWORD" -e RIG_APP_CLIENT_SECRET="$APP_CLIENT_SECRET" \
    "$RIG_IMAGE" python -I /rig/rig.py "$@"
}

api=""
start_api() {  # start_api <App1Client> <App2Client> [FragmentClients]
  if [ -n "$api" ]; then docker rm -f "$api" >/dev/null; fi
  api="$(docker run -d --network "container:$issuer" \
    -e MockApi__Issuer="$ISSUER_URL" \
    -e MockApi__MetadataAddress="$ISSUER_URL/.well-known/openid-configuration" \
    -e MockApi__App1Client="$1" -e MockApi__App2Client="$2" -e MockApi__FragmentClients="${3:-}" \
    "$API_IMAGE")"
  started+=("$api")
  sleep 3
  echo "run: mock API started: App1Client=$1 App2Client=$2 FragmentClients=${3:-(unset)}"
  docker logs "$api" 2>&1 | grep ' listening on ' | sed 's/^/run:   mock API says: /'
}

# What the mock API asked of the issuer: every request in the issuer's access log that the rig
# did not send (the rig names itself in User-Agent). Method, path and status only.
api_requests() {
  echo "run: issuer requests not sent by the rig, since the issuer started:"
  # Counted three ways so the filter can be checked: the lines the rig sent and the lines it did
  # not must add up to every line of the access log. Nothing of the log is written to a file.
  all_lines="$(docker logs "$issuer" 2>&1 | grep -c 'http.access-log' || true)"
  rig_lines="$(docker logs "$issuer" 2>&1 | grep 'http.access-log' | grep -c 'r1885-rig' || true)"
  other_lines="$(docker logs "$issuer" 2>&1 | grep 'http.access-log' | grep -vc 'r1885-rig' || true)"
  echo "run:   access-log lines: $all_lines in all, $rig_lines sent by the rig, $other_lines not"
  docker logs "$issuer" 2>&1 | grep 'http.access-log' | { grep -v 'r1885-rig' || true; } \
    | sed -E 's/.*"(GET|POST|PUT|DELETE|HEAD|OPTIONS) ([^ ?"]*)[^"]*" ([0-9]{3}).*"([^"]*)"$/run:   \1 \2 -> \3, User-Agent "\4"/' \
    | sort | uniq -c
}

rig setup
rig isolation

echo; echo "== 1. The app's own client, admitted; one mapper at a time =="
start_api app1-gateway app2-placeholder
echo "run: before any request reached the mock API:"
api_requests
rig notoken
api_requests
rig ladder
api_requests

echo; echo "== 2. Before admission: the listener admits the app's client only =="
rig calls before
api_requests

echo; echo "== 3. The tooling client admitted on /pad only, beside the app's (MockApi:FragmentClients) =="
start_api app1-gateway app2-placeholder orders-tooling
rig calls pad-only
api_requests

echo; echo "== 4. After admission: the listeners admit the tooling client (MockApi:App1Client, App2Client) =="
start_api orders-tooling orders-tooling
rig calls after
api_requests

echo; echo "== 5. The device authorization grant through the tooling client =="
rig device
api_requests

echo; echo "== 6. Redirects and the app's client without its secret =="
rig loopback

echo; echo "run: containers this run started that are still running, by image:"
for id in "${started[@]}"; do docker ps --no-trunc --filter "id=$id" --format 'run:   {{.Image}}'; done

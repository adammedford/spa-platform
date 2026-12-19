#!/usr/bin/env bash
# entry.sh -- run once inside the rig's container after it starts (up.sh does it).
#
#   RIG_TRUST=1 (default)  the `front` and `estate` authorities go into the three stores the engines
#                          read: the distribution's bundle (WebKit), the user's NSS database
#                          (Chromium) and a seed for a Firefox profile's own cert9.db.
#   RIG_TRUST=0            no store is written: the container for notrust.mjs.
#   RIG_CELL=1 (default)   start the hermetic cell and wait for it.
#
# Every store written here is the container's own and goes with the container. Nothing here
# touches the workstation: no keychain, no hosts file, no published port.
set -euo pipefail
mkdir -p /rig/run /rig/run/results /rig/profiles
[ -d /certs/ws ] || bash /rigsrc/make-certs.sh /certs
if [ "${RIG_TRUST:-1}" = 1 ]; then
  for ca in front estate; do cp "/certs/ws/ca-$ca.crt" "/usr/local/share/ca-certificates/rig-$ca.crt"; done
  update-ca-certificates >/dev/null 2>&1
  mkdir -p "$HOME/.pki/nssdb" /rig/ff-seed
  for db in "$HOME/.pki/nssdb" /rig/ff-seed; do
    [ -f "$db/cert9.db" ] || certutil -d "sql:$db" -N --empty-password
    for ca in front estate; do certutil -d "sql:$db" -A -t "C,," -n "rig-$ca" -i "/certs/ws/ca-$ca.crt"; done
  done
fi
bash /rigsrc/sync.sh
if [ "${RIG_CELL:-1}" = 1 ]; then
  RIG_CELL_CERT=/certs/cell/cell.crt RIG_CELL_KEY=/certs/cell/cell.key RIG_CELL_ADDRESS=127.0.0.2 RIG_CELL_PORT=8443 \
    nohup dotnet /cell/tests/e2e/bin/Debug/net10.0/Gateway.E2ETests.dll front-cell 19081 > /rig/run/cell.log 2>&1 &
  echo $! > /rig/run/cell.pid
  for _ in $(seq 1 60); do grep -q 'front-cell ready' /rig/run/cell.log 2>/dev/null && break; sleep 1; done
  tail -n 3 /rig/run/cell.log
fi
echo "entry done: trust=${RIG_TRUST:-1} cell=${RIG_CELL:-1}"

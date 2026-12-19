#!/usr/bin/env bash
# down.sh -- remove the rig's containers and its network. The certificates, keys, stores and
# browser profiles were the containers' own and go with them.
docker rm -f ft1899 ft1899-notrust >/dev/null 2>&1
docker network rm front-trust-1899 >/dev/null 2>&1
echo "removed: ft1899, ft1899-notrust, network front-trust-1899"

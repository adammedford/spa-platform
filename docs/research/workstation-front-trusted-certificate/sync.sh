#!/usr/bin/env bash
# sync.sh -- inside the container: copy the rig's scripts beside the installed packages (an ES
# module resolves its imports from where it sits), and the reference client into the dev server's
# public folder. The dev server's root is a copy, so its file watcher sees ordinary local writes.
set -euo pipefail
cp /rigsrc/*.mjs /rig/
mkdir -p /rig/front /rig/spa/src /rig/spa/public
cp /rigsrc/front/vite.config.mjs /rig/front/
cp /rigsrc/spa/index.html /rig/spa/
cp /rigsrc/spa/src/*.js /rig/spa/src/
cp /cell/client/bff-client.js /rig/spa/public/bff-client.js

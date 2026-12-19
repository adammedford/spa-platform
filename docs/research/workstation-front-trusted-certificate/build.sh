#!/usr/bin/env bash
# build.sh [<commit>] -- builds the rig's image, front-trust-1899:1, from a clean export of <commit>
# (default ff37cff6, origin/main on 2026-12-18) with front-cell-trusted.patch applied. The export
# lives in a temporary directory outside the repository and is removed afterwards; no file the
# solution builds is changed in any checkout.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
commit="${1:-ff37cff6}"
work="$(mktemp -d "${TMPDIR:-/tmp}/front-trust-1899.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir "$work/tree"
git -C "$(git -C "$here" rev-parse --show-toplevel)" archive "$commit" | tar -x -C "$work/tree"
git -C "$work/tree" init -q
git -C "$work/tree" apply --check "$here/front-cell-trusted.patch"
git -C "$work/tree" apply "$here/front-cell-trusted.patch"
rm -rf "$work/tree/.git"
docker build -t front-trust-1899:1 -f "$here/Dockerfile" "$work"

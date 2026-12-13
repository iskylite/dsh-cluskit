#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
export PATH="$root/bin:$PATH"
export DSH_HOME="${DSH_HOME:-$HOME/.cluskit-web}"
umask 077
mkdir -p -- "$DSH_HOME"
exec "$root/bin/node" "$root/deploy/linux/cluskit-web.mjs" "$@"

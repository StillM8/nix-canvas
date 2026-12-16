#!/usr/bin/env bash
# Capture each view of the NixCanvas UI, driving the view buttons with a
# small injected script. Chromium's --screenshot flag cannot click, so we
# use the DevTools protocol via a tiny Node script instead.
set -euo pipefail

URL="${1:-http://127.0.0.1:8482/}"
OUTDIR="${2:-/tmp/nixcanvas-views}"
mkdir -p "$OUTDIR"

cd "$(dirname "$0")/.."

node scripts/capture-views.mjs "$URL" "$OUTDIR"

echo "--- captured ---"
ls -la "$OUTDIR"

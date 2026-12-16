#!/usr/bin/env bash
# Render the NixCanvas UI in headless Chromium and capture a screenshot.
#
# The DSH browser tool refuses loopback addresses, so the UI is verified
# with Chromium directly. The console output is captured too, so a
# JavaScript error is visible even if the screenshot looks plausible.
set -euo pipefail

URL="${1:-http://127.0.0.1:8482/}"
OUT="${2:-/tmp/nixcanvas.png}"
WAIT="${3:-4500}"

chromium \
  --headless \
  --no-sandbox \
  --disable-gpu \
  --hide-scrollbars \
  --window-size=1600,1000 \
  --virtual-time-budget="${WAIT}" \
  --enable-logging=stderr \
  --v=0 \
  --screenshot="${OUT}" \
  "${URL}" 2>/tmp/chromium-console.txt || true

echo "--- screenshot: ${OUT} ---"
ls -la "${OUT}" 2>/dev/null || echo "NO SCREENSHOT"
echo "--- console (errors only) ---"
grep -iE "error|exception|failed|uncaught" /tmp/chromium-console.txt 2>/dev/null | grep -viE "gpu|dbus|sandbox|GL |vulkan|egl|voice|bluetooth|DevTools|Fontconfig" | head -20 || true
echo "--- console tail ---"
tail -5 /tmp/chromium-console.txt 2>/dev/null || true

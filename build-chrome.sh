#!/usr/bin/env bash
# Copyright (C) 2026 Tobias Mueller
# SPDX-License-Identifier: AGPL-3.0-or-later
# Test build: the extension with the test control API (globalThis.__streamdl). Not for release (BUILD.md).
#   ./build-chrome.sh          Chromium (MV3) into .output/chrome-mv3. tests/test_streamdl.py loads it from there.
#   ./build-chrome.sh firefox  Firefox (MV2) into .output-test/firefox-mv2. tests/test_firefox.py calls this.
#   ./build-chrome.sh firefox-mv3  Firefox MV3 (event page) into .output-test/firefox-mv3. tests/test_firefox.py --mv3 calls this.
set -euo pipefail
cd "$(dirname "$0")"
export COREPACK_HOME="${COREPACK_HOME:-$HOME/.cache/corepack-streamdl}" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
mkdir -p "$COREPACK_HOME"
corepack prepare pnpm@10 --activate >/dev/null
[ -d node_modules ] || corepack pnpm@10 install --ignore-scripts --frozen-lockfile
export STREAMDL_TEST=1
if [ "${1:-chrome}" = firefox ]; then
  STREAMDL_OUTDIR=.output-test WXT_BROWSER=firefox corepack pnpm@10 exec wxt build -b firefox
  echo "built -> $(pwd)/.output-test/firefox-mv2"
elif [ "${1:-}" = firefox-mv3 ]; then
  STREAMDL_OUTDIR=.output-test WXT_BROWSER=firefox corepack pnpm@10 exec wxt build -b firefox --mv3
  echo "built -> $(pwd)/.output-test/firefox-mv3"
else
  WXT_BROWSER=chrome corepack pnpm@10 exec wxt build -b chrome
  echo "built -> $(pwd)/.output/chrome-mv3"
fi

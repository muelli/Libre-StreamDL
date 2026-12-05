#!/usr/bin/env bash
# Copyright (C) 2026 Tobias Mueller
# SPDX-License-Identifier: AGPL-3.0-or-later
# Build the Chromium (MV3) extension and copy it to ../streamdl-build (what the probe and the harness load).
set -euo pipefail
cd "$(dirname "$0")"
export COREPACK_HOME="${COREPACK_HOME:-$HOME/.cache/corepack-streamdl}" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
mkdir -p "$COREPACK_HOME"
corepack prepare pnpm@10 --activate >/dev/null
[ -d node_modules ] || corepack pnpm@10 install --ignore-scripts --frozen-lockfile
WXT_BROWSER=chrome corepack pnpm@10 exec wxt build -b chrome
rm -rf ../streamdl-build
cp -r .output/chrome-mv3 ../streamdl-build
echo "built -> $(cd .. && pwd)/streamdl-build"

#!/usr/bin/env bash
# Copyright (C) 2026 Tobias Mueller
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Rebuild the Firefox extension from .output/streamdl-<version>-sources.zip in a fresh directory and compare every
# file with .output/firefox-mv2 and with the files in .output/streamdl-<version>-firefox.zip.
# Run `pnpm zip` first. Usage: scripts/verify-reproducible.sh [work-dir]   (default: $HOME/.cache/streamdl-repro)
set -euo pipefail
cd "$(dirname "$0")/.."
export COREPACK_HOME="${COREPACK_HOME:-$HOME/.cache/corepack-streamdl}" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
here=$PWD
ver=$(node -p 'require("./package.json").version')
pm=$(node -p 'require("./package.json").packageManager')
w="${1:-$HOME/.cache/streamdl-repro}"
rm -rf "$w"; mkdir -p "$w/build" "$w/zip"
(cd "$w/build" && unzip -q "$here/.output/streamdl-$ver-sources.zip" \
  && corepack "$pm" install --frozen-lockfile >/dev/null && corepack "$pm" zip >/dev/null)
(cd "$w/zip" && unzip -q "$here/.output/streamdl-$ver-firefox.zip")
sums() { (cd "$1" && find . -type f -exec sha256sum {} + | sort -k2); }
sums "$here/.output/firefox-mv2" > "$w/local.sha"
sums "$w/build/.output/firefox-mv2" > "$w/rebuilt.sha"
sums "$w/zip" > "$w/uploaded.sha"
diff "$w/local.sha" "$w/rebuilt.sha"
diff "$w/uploaded.sha" "$w/rebuilt.sha"
echo "reproducible: $(wc -l < "$w/rebuilt.sha") files identical (local build, rebuild from sources zip in $w/build, files in the zip)"

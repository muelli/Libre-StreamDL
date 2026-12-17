#!/usr/bin/env bash
# Copyright (C) 2026 Tobias Mueller
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Rebuilds the Firefox extension from the sources zip in a new directory.
# Compares each file with the local build and with the Firefox zip.
# Usage: scripts/verify-reproducible.sh [work-dir] [firefox-mv3] (after `pnpm zip`, or `pnpm zip:firefox-mv3` for the MV3 build)
set -euo pipefail
cd "$(dirname "$0")/.."
export COREPACK_HOME="${COREPACK_HOME:-$HOME/.cache/corepack-streamdl}" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=1
here=$PWD
ver=$(node -p 'require("./package.json").version')
pm=$(node -p 'require("./package.json").packageManager')
w="${1:-$HOME/.cache/segmentum-repro}"
# Default: the Firefox MV2 build (the AMO file). "firefox-mv3": the Firefox MV3 build.
target="${2:-firefox-mv2}"
if [ "$target" = firefox-mv3 ]; then zipname="firefox-mv3"; zipcmd="zip:firefox-mv3"; else zipname="firefox"; zipcmd="zip"; fi
rm -rf "$w"; mkdir -p "$w/build" "$w/zip"
(cd "$w/build" && unzip -q "$here/.output/segmentum-$ver-sources.zip" \
  && corepack "$pm" install --frozen-lockfile >/dev/null && corepack "$pm" "$zipcmd" >/dev/null)
(cd "$w/zip" && unzip -q "$here/.output/segmentum-$ver-$zipname.zip")
sums() { (cd "$1" && find . -type f -exec sha256sum {} + | sort -k2); }
sums "$here/.output/$target" > "$w/local.sha"
sums "$w/build/.output/$target" > "$w/rebuilt.sha"
sums "$w/zip" > "$w/uploaded.sha"
diff "$w/local.sha" "$w/rebuilt.sha"
diff "$w/uploaded.sha" "$w/rebuilt.sha"
echo "reproducible: $(wc -l < "$w/rebuilt.sha") files identical (local build, rebuild from sources zip in $w/build, files in the zip)"

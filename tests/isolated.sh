#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# Run a command in a transient systemd service. When the command ends, systemd kills every process it started.
# Use it for browser tests. It removes stale geckodriver, Firefox and Chromium processes.
set -euo pipefail
exec systemd-run --user --pipe --wait --collect --quiet \
  -p KillMode=control-group -p WorkingDirectory="$PWD" -E PATH -E HOME -E COREPACK_HOME -E CI -E TMPDIR -E STREAMDL_SHOTS \
  -p MemoryMax="${ISOLATED_MEMORY_MAX:-6G}" "$@"

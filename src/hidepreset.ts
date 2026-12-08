/**
 * Copyright (C) 2026 Tobias Mueller
 *
 * This file is part of StreamDL.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * StreamDL is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * StreamDL is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
 */

// Shipped "ads and trackers" hide rules (src/js/hiderules.ts). Data only, never fetched.
// Keep the list small: hosts that serve only ad or tracking media, and paths of tracking pixels.

import type { HideRule } from "./js/hiderules";

export const PRESET: HideRule[] = [
  { id: "preset:doubleclick", type: "glob", pattern: "*://*.doubleclick.net/*", minSize: 0, enabled: true },
  { id: "preset:2mdn", type: "glob", pattern: "*://*.2mdn.net/*", minSize: 0, enabled: true },
  { id: "preset:googlesyndication", type: "glob", pattern: "*://*.googlesyndication.com/*", minSize: 0, enabled: true },
  { id: "preset:imasdk", type: "glob", pattern: "*://imasdk.googleapis.com/*", minSize: 0, enabled: true },
  { id: "preset:innovid", type: "glob", pattern: "*://*.innovid.com/*", minSize: 0, enabled: true },
  { id: "preset:spotx", type: "glob", pattern: "*://*.spotxchange.com/*", minSize: 0, enabled: true },
  { id: "preset:springserve", type: "glob", pattern: "*://*.springserve.com/*", minSize: 0, enabled: true },
  { id: "preset:teads", type: "glob", pattern: "*://*.teads.tv/*", minSize: 0, enabled: true },
  { id: "preset:adsrvr", type: "glob", pattern: "*://*.adsrvr.org/*", minSize: 0, enabled: true },
  { id: "preset:moat", type: "glob", pattern: "*://*.moatads.com/*", minSize: 0, enabled: true },
  { id: "preset:pixel", type: "regex", pattern: "/(tracking[-_]?)?pixel[^/]*\\.(mp4|webm|gif|mp3)(\\?|$)", minSize: 0, enabled: true },
  { id: "preset:beacon", type: "regex", pattern: "/(beacon|impression)[^/]*\\.(mp4|webm|mp3)(\\?|$)", minSize: 0, enabled: true },
];

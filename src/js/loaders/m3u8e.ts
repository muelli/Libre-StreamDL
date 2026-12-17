/**
 * Copyright (C) 2020 Hari Saksena <hari.mail@protonmail.ch>
 * Copyright (C) 2026 Tobias Mueller
 *
 * This file is part of StreamDL.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later AND AGPL-3.0-or-later
 *
 * Upstream notice:
 *
 * StreamDL is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * StreamDL is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with StreamDL.  If not, see <http://www.gnu.org/licenses/>.
 *
 * The modifications by Tobias Mueller (2026) are free software: you can
 * redistribute and/or modify them under the terms of the GNU Affero General
 * Public License as published by the Free Software Foundation, either version 3
 * of the License, or (at your option) any later version.
 *
 * Section 13 of the GNU GPL v3 permits combining this file with work licensed
 * under the GNU AGPL v3. Segmentum as a whole is distributed under the GNU Affero
 * General Public License, version 3 or later (see COPYING). The upstream parts of
 * this file remain available under the GNU GPL, version 3 or later (see
 * LICENSES/GPL-3.0-or-later.txt).
 *
 * @format
 */

import { Manifest, Parser } from "m3u8-parser";

import { Loader } from "./Loader";
import { safeFetchSize } from "../common";

export class M3U8ELoader extends Loader {
  remux = true;
  manifest?: Manifest;

  constructor(source: string, referer: string | undefined) {
    super(source, referer);

    // An inline playlist from the page source can have JSON escapes. Decode them.
    if (source.includes("\\n") || source.includes("\\u"))
      source = JSON.parse(`"${source.replace(/"/g, '\\"')}"`);

    const parser = new Parser();
    parser.push(source);
    this.manifest = parser.manifest;
    parser.end();

    this.manifest.playlists?.forEach(p => safeFetchSize(p.uri, this.referer));

    this.videoTrackSelected = this.addVideoTrack("Stream");

    let previousOffset = 0;
    this.manifest.segments.forEach(s => {
      let range = undefined;
      if (s.byterange) {
        let length = s.byterange!.length;
        let offset = s.byterange?.offset ?? previousOffset;
        previousOffset = offset + length;

        range = {
          start: offset,
          end: offset + (length - 1)
        }
      }

      this.addVideoTrackSegment(this.videoTrackSelected, {
        url: s.uri,
        range: range,
        alotted: false
      });
    });

    this.addAudioTrack("Auto");

    this.progressMode = 1;

    this.updateSize();
  }
}
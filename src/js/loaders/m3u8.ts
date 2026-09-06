/**
 * Copyright (C) 2020 Hari Saksena <hari.mail@protonmail.ch>
 *
 * This file is part of StreamDL.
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
 * @format
 */

import { Manifest, Parser } from "m3u8-parser";

import { Loader } from "./Loader";
import { safeFetch, safeFetchSize } from "../common";

export class M3U8Loader extends Loader {
  playlistUrl: string;
  manifest?: Manifest;

  constructor(source: string, referer: string | undefined) {
    super(source, referer);

    this.playlistUrl = source;

    this.progressMode = 1;
  }

  async fetch(tabId: number) {
    try {
      // Fetch manifest from url
      let res = await safeFetch(this.playlistUrl, this.referer);
      let manifest = await res.text();

      // Parse manifest
      const parser = new Parser();
      parser.push(manifest);
      parser.end();
      this.manifest = parser.manifest;

      // Trigger requests for all playlist urls
      this.manifest.playlists?.forEach(p => safeFetchSize(p.uri, this.referer));

      // Initialize track
      this.videoTrackSelected = this.addVideoTrack("Stream");

      // Iterate through track segments
      let previousOffset = 0;
      this.manifest.segments.forEach(s => {
        // Calculate segment range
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

        // Save segment info
        this.addVideoTrackSegment(this.videoTrackSelected, {
          url: new URL(s.uri, this.playlistUrl).href,
          range: range,
          bytes: [],
          alotted: false
        });
      });

      this.addAudioTrack("Auto");

      // Set segment statuses
      this.progress.segmentsStatus = new Array(this.videoTrack.segments.length);

      // Signal size change
      this.emit("size", { size: this.progress.segmentsStatus.length, progressMode: this.progressMode });

      // Approximate file name from url
      this.fileName = (
        decodeURIComponent(this.playlistUrl).match(/([^\/]+\.m3u8)/)?.[1] ||
        "stream.m3u8"
      ).replace(".m3u8", ".mp4");

      // Signal fetched
      await super.fetch(tabId);
    } catch (error: any) {
      console.error("Error fetching playlist:", error.message);
    }
  }
}

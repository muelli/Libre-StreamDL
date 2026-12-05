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
 * under the GNU AGPL v3. StreamDL as a whole is distributed under the GNU Affero
 * General Public License, version 3 or later (see COPYING). The upstream parts of
 * this file remain available under the GNU GPL, version 3 or later (see
 * LICENSES/GPL-3.0-or-later.txt).
 *
 * @format
 */

import { Manifest, Parser } from "m3u8-parser";

import { Loader } from "./Loader";
import { safeFetch, safeFetchSize } from "../common";

interface MediaResponse {
  clip_id: string;
  base_url: string;
  video: VideoTrack[];
  audio: AudioTrack[];
}

interface BaseTrack {
  id: string;
  avg_id: string;
  base_url: string;
  format: string;
  mime_type: string;
  codecs: string;
  bitrate: number;
  avg_bitrate: number;
  duration: number;
  max_segment_duration: number;
  init_segment: string;
  init_segment_url: string;
  segments: Segment[];
}

interface VideoTrack extends BaseTrack {
  framerate: number;
  width: number;
  height: number;
}

interface AudioTrack extends BaseTrack {
  channels: number;
  sample_rate: number;
  audio_primary: boolean;
}

interface Segment {
  start: number;
  end: number;
  url: string;
  size: number;
}

export class JSONDASH extends Loader {
  playlistUrl: string;
  manifest?: Manifest;

  constructor(source: string, referer: string | undefined) {
    super(source, referer);

    this.playlistUrl = source;

    this.progressMode = 1;
  }

  async fetch(tabTitle?: string) {
    try {
      // Fetch manifest
      let res = await safeFetch(this.playlistUrl, this.referer);
      let json: MediaResponse = JSON.parse(await res.text());

      // Add all qualities
      let base_url = json.base_url;

      json.video.forEach((video, index) => {
        // Get video init segment
        let init_segment = video.init_segment;
        let init_bytes = Uint8Array.from(atob(init_segment), c => c.charCodeAt(0));

        // Initialize track
        let trackId = this.addVideoTrack(video.width + "x" + video.height);

        // Save init segment
        this.addVideoTrackSegment(trackId, {
          url: "#",
          inline: init_bytes,
          done: true,
          alotted: true,
          persistent: true
        });

        // Iterate through video segments
        let video_base_url = video.base_url;
        video.segments.forEach(segment => {
          let url = new URL(base_url + video_base_url + segment.url, this.playlistUrl).href;

          // Set track segments info
          this.addVideoTrackSegment(trackId, {
            url: url,
            alotted: false
          });
        });
      });
      json.audio.forEach((audio, index) => {
        // Get video init segment
        let init_segment = audio.init_segment;
        let init_bytes = Uint8Array.from(atob(init_segment), c => c.charCodeAt(0));

        // Initialize track
        let trackId = this.addAudioTrack(audio.codecs + "@" + Math.round(audio.avg_bitrate / 1000) + "kbps");

        // Save init segment
        this.addAudioTrackSegment(trackId, {
          url: "#",
          inline: init_bytes,
          done: true,
          alotted: true,
          persistent: true
        });

        // Iterate through video segments
        let audio_base_url = audio.base_url;
        audio.segments.forEach(segment => {
          let url = new URL(base_url + audio_base_url + segment.url, this.playlistUrl).href;

          // Set track segments info
          this.addAudioTrackSegment(trackId, {
            url: url,
            alotted: false
          });
        });
      });

      this.updateSize();

      // Approximate file name from url
      this.fileName = (
        decodeURIComponent(this.playlistUrl).match(/([^\/]+\.json)/)?.[1] ||
        "dash.json"
      ).replace(".json", ".mp4");

      // Signal fetched
      await super.fetch(tabTitle);
    } catch (error: any) {
      console.error("Error fetching playlist:", error.message);
      throw error;
    }
  }
}

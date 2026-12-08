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

import { safeFetch } from "../common";
import { Loader } from "./Loader";

export class FileLoader extends Loader {
  constructor(source: string, referer: string | undefined, ext?: string) {
    super(source, referer, ext);

    // A single file is one track with one segment.
    this.addVideoTrackSegment(this.addVideoTrack("File"),
      {
        url: source,
        alotted: false
      }
    );
    this.addAudioTrack("Auto");
  }

  async fetch(tabTitle?: string) {
    try {
      const response = await safeFetch(this.videoTrack.segments[0].url, this.referer, { method: "HEAD" });
      // Wiki pages have names like "File:Clip.webm". Such a link is a web page, not media.
      const type = response.headers.get("Content-Type") ?? "";
      if (/^(text\/html|application\/xhtml)/i.test(type))
        throw new Error("not a media file: the server sends a web page (" + type + ")");

      if (response.headers.has("Content-Length"))
        this.progress.totalBytes = Number(response.headers.get("Content-Length"));
      else
        this.progress.totalBytes = -1;
      this.updateSize();

      const contentDisposition = response.headers.get("Content-Disposition")?.match(/[A-Za-z0-9._+-]+\.[A-Za-z0-9]{2,5}/g)?.pop() || null;
      if (contentDisposition)
        this.fileName = contentDisposition;
      else
        this.fileName = decodeURIComponent(new URL(this.videoTrack.segments[0].url).pathname.split("/").pop() ?? "")
          .match(/^[^/]+\.[A-Za-z0-9]{2,5}$/)?.[0] || "video." + (this.ext ?? "mp4");

      await super.fetch(tabTitle);
    } catch (error: any) {
      console.error("Error fetching size:", error.message);
      throw error;
    }
  }
}
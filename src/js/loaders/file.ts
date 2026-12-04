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

import { safeFetch } from "../common";
import { Loader } from "./Loader";

export class FileLoader extends Loader {
  constructor(source: string, referer: string | undefined, ext?: string) {
    super(source, referer, ext);

    // Add one track one segment for single file
    this.addVideoTrackSegment(this.addVideoTrack("File"),
      {
        url: source,
        bytes: [],
        alotted: false
      }
    );
    this.addAudioTrack("Auto");
  }

  async fetch(tabTitle?: string) {
    try {
      // Fetch
      const response = await safeFetch(this.videoTrack.segments[0].url, this.referer, { method: "HEAD" });

      // File Size
      if (response.headers.has("Content-Length"))
        this.progress.totalBytes = Number(response.headers.get("Content-Length"));
      else
        this.progress.totalBytes = -1;
      this.updateSize();

      // File Name
      const contentDisposition = response.headers.get("Content-Disposition")?.match(/[A-Za-z0-9._+-]+\.[A-Za-z0-9]{2,5}/g)?.pop() || null;
      if (contentDisposition)
        this.fileName = contentDisposition;
      else
        this.fileName = decodeURIComponent(new URL(this.videoTrack.segments[0].url).pathname.split("/").pop() ?? "")
          .match(/^[^/]+\.[A-Za-z0-9]{2,5}$/)?.[0] || "video." + (this.ext ?? "mp4");

      // Signal fetched
      await super.fetch(tabTitle);
    } catch (error: any) {
      console.error("Error fetching size:", error.message);
      throw error;
    }
  }
}
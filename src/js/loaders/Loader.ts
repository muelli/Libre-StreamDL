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

import { EventEmitter } from "eventemitter3";
import { safeFetch } from "../common";

const PROGRESS_UPDATE_INTERVAL = 500;

export enum ProgressMode {
  BYTES = 0,
  ITEMS = 1
};

export class Loader {
  emitter: EventEmitter<string | symbol, any>;
  bytes: Uint8Array<ArrayBufferLike>[];
  progressMode: ProgressMode;
  progressTimer: any;
  transferred: number;
  chunkProgress: number;
  segmentsDone: number;
  paused: boolean;
  progress: { percent: number; total: number; done: number; speed: number; eta: number; timeElapsed: number; avgSpeed: number; startTime: number; };
  sources: {
    url: string,
    range?: {
      start: number,
      end: number
    }
  }[];
  referer: string;
  fileName: string;
  fetched: boolean;
  ext?: string;

  get size() {
    return this.progress.total;
  }

  set size(size: any) {
    this.progress.total = size;
    this.emit("size", { size: this.size, progressMode: this.progressMode });
  }

  constructor(source: string, referer: string | undefined, ext?: string) {
    this.emitter = new EventEmitter();

    this.bytes = [];

    // Progress metrics
    this.progressMode = ProgressMode.BYTES;
    this.progressTimer;
    this.transferred = 0;
    this.chunkProgress = 0; // Amount of bytes or items transferred, this will be updated constantly and pushed onto progress.done on progress update
    this.segmentsDone = 0;
    this.paused = false;
    this.progress = {
      percent: 0,
      total: 0,
      done: 0,
      speed: 0,
      eta: 0,
      timeElapsed: 0,
      avgSpeed: 0,
      startTime: 0,
    };

    this.sources = [];
    this.referer = referer || "";
    this.fileName = "stream.mp4";
    this.size = -1;
    this.fetched = false;
    this.ext = ext;
  }

  emit(event: string, args?: any) {
    this.emitter.emit(event, args);
  }

  async fetch(tabId: number) {
    if (tabId >= 0) {
      const tab = await browser.tabs.get(tabId);
      this.fileName =
        tab.title
          ?.replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
          .replace(/\s+/g, "_")
          .trim() +
        "_" +
        this.fileName;
    }

    this.emit("fetched");
  }

  async start() {
    try {
      // Set start time
      this.progress.startTime = Date.now();

      // Read all urls
      for (const source of this.sources.slice(this.segmentsDone, this.sources.length)) {

        // Resume support
        let range = source.range ?? {
          start: 0
        };
        if (this.chunkProgress > 0)
          range.start += this.chunkProgress;

        // Download segment
        await this.load(source.url, source.range);

        // Update progress
        this.chunkProgress = 0;
        this.segmentsDone += 1;
        this.updateProgress();
      }

      // Save concatenated file
      this.save();
    }
    catch (error: any) {
      // Report error
      if (!this.paused)
        this.interruptDownload(error);
    }
  }

  async load(url: string, range: { start: number, end?: number } | undefined) {
    // Fetch download
    const res = await safeFetch(url, this.referer, range && {
      headers: {
        Range: `bytes=${range.start}-${range.end ?? ""}`
      }
    });
    const stream = res.body?.getReader();
    if (!stream)
      throw Error("LOADER(START): Server response missing.");

    // Start progress tracker and emit started event in case first chunk
    if (this.bytes.length == 0)
      this.emit("started");

    // Read all chunks
    while (true) {
      // Detect paused
      if (this.paused)
        throw null;

      // Read chunk
      let bytes = await stream.read();
      if (bytes.done) {
        break;
      }

      // Concatenate chunk
      this.bytes.push(bytes.value);
      this.chunkProgress += bytes.value.length;
      this.transferred += bytes.value.length;
      this.updateProgress();
    }
  }

  pause() {
    // Stop progress tracker and emit paused event
    this.paused = true;
    this.emit("paused");
  }

  resume() {
    // Start progress tracker and emit started event
    this.paused = false;
    this.emit("started");
    this.start();
  }

  interruptDownload(err: Error) {
    // Stop progress tracker, log error and emit error event
    console.error(err.message);
    this.emit("error");
  }

  save() {
    // Save downloaded file

    // Add object url
    let objectURL = URL.createObjectURL(new Blob(this.bytes));

    // Start download
    browser.downloads.download({
      url: objectURL,
      filename: this.fileName,
    }).then(() => {
      // Revoke URL
      URL.revokeObjectURL(objectURL);

      // Clear chunks
      this.bytes = [];

      // Emit completed event
      this.emit("completed");
    });
  }

  updateProgress() {
    // Calc size
    if (this.transferred > 0)
      this.progressMode = 0;

    // Approximate segment size
    let segmentSize = this.segmentsDone > 0 ? (this.transferred - this.chunkProgress) / this.segmentsDone : this.chunkProgress;
    this.size = segmentSize * this.sources.length;

    // Calc bytes
    let deltaDone = this.transferred - this.progress.done;
    this.progress.done = this.transferred;

    // Calc time
    let deltaTime = (Date.now() - this.progress.startTime) / 1000;
    this.progress.startTime = Date.now();
    this.progress.timeElapsed += deltaTime;

    // Calc speed
    this.progress.speed = deltaDone / deltaTime;
    this.progress.avgSpeed = this.progress.done / this.progress.timeElapsed;

    // Calc percent
    this.progress.percent = this.progress.done / this.progress.total;
    this.progress.eta = ((1 - this.progress.percent) * this.progress.done) / this.progress.avgSpeed;


    if (this.progress.percent >= 1) {
      this.progress.percent = 1;
      this.progress.eta = 0;
    }

    this.emit("progress", this.progress);
  }
}
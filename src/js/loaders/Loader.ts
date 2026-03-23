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
import WorkerModule from "./SegmentWorker?worker";

const PROGRESS_UPDATE_INTERVAL = 500;
const THREADS_COUNT = 30;

export enum ProgressMode {
  BYTES = 0,
  ITEMS = 1
};

export class Loader {
  emitter: EventEmitter<string | symbol, any>;
  progressMode: ProgressMode;
  progressTimer: any;
  progress: { percent: number; total: number; done: number; speed: number; eta: number; timeElapsed: number; avgSpeed: number; startTime: number; };
  sources: {
    url: string,
    range?: {
      start: number,
      end: number
    },
    bytes: Uint8Array<ArrayBufferLike>[],
    alotted: boolean
  }[];
  referer: string;
  fileName: string;
  paused: boolean;
  fetched: boolean;
  ext?: string;
  workers: { worker: Worker, active: boolean }[];

  get size() {
    return this.progress.total;
  }

  set size(size: any) {
    this.progress.total = size;
    this.emit("size", { size: this.size, progressMode: this.progressMode });
  }

  constructor(source: string, referer: string | undefined, ext?: string) {
    this.emitter = new EventEmitter();

    // Progress metrics
    this.progressMode = ProgressMode.BYTES;
    this.progressTimer;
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
    this.paused = false;
    this.fetched = false;
    this.ext = ext;

    this.workers = [];
    for (let i = 0; i < THREADS_COUNT; i++)
      this.workers.push({
        worker: new WorkerModule(), active: false
      });
    this.workers.forEach(worker => {
      worker.worker.onmessage = (e) => {
        switch (e.data.message) {
          case "complete":
            this.sources[e.data.index].bytes = e.data.data.bytes;
            worker.active = false;
            this.startWorkers();
            break;
          case "progress":
            this.updateProgress(e.data.data.deltaBytes, e.data.data.segmentDone);
            break;
          case "interrupt":
            this.interruptDownload();
            break;
        }
      }
    });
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

  start() {
    // Set start time
    this.progress.startTime = Date.now();

    this.startWorkers();
  }

  async startWorkers() {
    if (this.paused)
      return;

    // Read all urls
    for (const source of this.sources.filter(source => !source.alotted)) {
      // Download segment
      for (const worker of this.workers.filter(worker => !worker.active)) {
        worker.worker.postMessage({
          message: "start",
          index: this.sources.indexOf(source),
          url: source.url,
          referer: this.referer,
          range: source.range
        });
        source.alotted = true;
        worker.active = true;
        this.emit("started");
        break;
      }
    }

    // Update progress
    this.updateProgress();

    // Save concatenated file
    if (this.sources.filter(source => source.bytes.length == 0).length == 0)
      this.save();
  }

  pause() {
    // Stop progress tracker and emit paused event
    this.workers.forEach(worker => worker.worker.postMessage({
      message: "pause"
    }));
    this.paused = true;
    this.emit("paused");
  }

  resume() {
    // Start progress tracker and emit started event
    this.workers.forEach(worker => worker.worker.postMessage({
      message: "resume"
    }));
    this.paused = false;
    this.emit("started");
  }

  interruptDownload() {
    this.emit("error");
  }

  save() {
    // Save downloaded file

    // Add object url
    let bytes: Uint8Array<ArrayBufferLike>[][] = [];
    this.sources.forEach(source => {
      bytes.push(source.bytes);
      source.bytes = [];
    })
    let objectURL = URL.createObjectURL(new Blob(([] as Uint8Array[]).concat(...bytes)));
    bytes = [];

    // Start download
    browser.downloads.download({
      url: objectURL,
      filename: this.fileName,
    }).then(() => {
      // Revoke URL
      URL.revokeObjectURL(objectURL);

      // Emit completed event
      this.emit("completed");
    });
  }

  updateProgress(deltaBytes: number = 0, segmentDone: number = 0) {
    // Calc bytes
    this.progress.done += deltaBytes;

    // Calc size
    if (this.progress.done > 0)
      this.progressMode = 0;

    // Approximate segment size
    if (this.sources.length > 1) {
      let bytesDone = 0;
      this.sources.filter(source => source.bytes.length > 0).forEach(source => bytesDone += source.bytes.reduce((sum, byte) => sum + byte.length, 0));
      let avgSegmentSize = bytesDone > 0 ? bytesDone / this.sources.filter(source => source.bytes.length > 0).length : segmentDone;
      this.size = avgSegmentSize * this.sources.length;
    }

    // Calc time
    let deltaTime = (Date.now() - this.progress.startTime) / 1000;
    this.progress.startTime = Date.now();
    this.progress.timeElapsed += deltaTime;

    // Calc speed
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
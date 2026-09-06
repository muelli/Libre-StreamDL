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
import { Log, LogType } from "../common";

interface Segment {
  url: string,
  range?: {
    start: number,
    end: number
  },
  bytes: Uint8Array<ArrayBufferLike>[],
  alotted: boolean,
  persistent?: boolean
};

interface Track {
  name: string,
  segments: Segment[]
}

const PROGRESS_UPDATE_INTERVAL = 500;

export enum ProgressMode {
  BYTES = 0,
  ITEMS = 1
};

export class Loader {
  emitter: EventEmitter<string | symbol, any>;
  progressMode: ProgressMode;
  progressTimer: any;
  progress: { percent: number; totalBytes: number; doneBytes: number; doneSegments: number; speed: number; eta: number; timeElapsed: number; avgSpeed: number; startTime: number; segmentsStatus: string[] };
  tracks: Track[];
  trackSelected: number;
  referer: string;
  fileName: string;
  paused: boolean;
  fetched: boolean;
  ext?: string;
  workers: { worker: Worker, active: boolean }[];

  get track(): Track { return this.tracks[this.trackSelected] }

  constructor(source: string, referer: string | undefined, ext?: string) {
    this.emitter = new EventEmitter();

    // Progress metrics
    this.progressMode = ProgressMode.BYTES;
    this.progressTimer;
    this.progress = {
      percent: 0,
      totalBytes: 0,
      doneBytes: 0,
      doneSegments: 0,
      speed: 0,
      eta: 0,
      timeElapsed: 0,
      avgSpeed: 0,
      startTime: 0,
      segmentsStatus: []
    };

    this.tracks = [];
    this.trackSelected = 0;
    this.referer = referer || "";
    this.fileName = "stream.mp4";
    this.paused = false;
    this.fetched = false;
    this.ext = ext;

    this.workers = [];

    // Set workers
    browser.storage.local.get().then(value => {
      let threads = Number(value.threads);
      if (!threads)
        threads = 1;

      for (let i = 0; i < threads; i++)
        this.workers.push({
          worker: new WorkerModule(), active: false
        });
      this.workers.forEach(worker => {
        worker.worker.onmessage = (e) => {
          switch (e.data.message) {
            case "complete":
              this.track.segments[e.data.index].bytes = e.data.data.bytes;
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
    this.progress.doneBytes = 0;
    this.progress.doneSegments = 0;
    this.paused = false;

    this.startWorkers();
  }

  async startWorkers() {
    if (this.paused)
      return;

    // Read all urls
    for (const source of this.track.segments.filter(source => !source.alotted)) {
      // Download segment
      for (const worker of this.workers.filter(worker => !worker.active)) {
        worker.worker.postMessage({
          message: "start",
          index: this.track.segments.indexOf(source),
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
    if (this.track.segments.filter(source => source.bytes.length == 0).length == 0)
      this.save().then(() => {
        // Clear stored bytes
        this.clear();

        // Emit completed event
        this.emit("completed");
      })
  }

  pause() {
    // Stop new segment loading and pause workers
    this.workers.forEach(worker => worker.worker.postMessage({
      message: "pause"
    }));
    this.paused = true;
    this.emit("paused");
  }

  stop() {
    // Pause workers, save download and clear
    this.pause();
    this.save().then(() => {
      // Clear stored bytes
      this.clear();

      // Emit stopped event
      this.emit("stopped");
    });
  }

  resume() {
    // Resume new segment loading and resume workers
    this.progress.startTime = Date.now();
    this.workers.forEach(worker => worker.worker.postMessage({
      message: "resume"
    }));
    this.paused = false;
    this.emit("started");
  }

  interruptDownload() {
    // Pause workers, clear download and emit error
    this.pause();
    this.clear();
    this.emit("error");
  }

  clear() {
    // Clear sources bytes and worker bytes
    for (let i = 0; i < this.tracks.length; i++)
      this.tracks[i].segments.forEach(source => {
        if (!source.persistent) {
          source.bytes = [];
          source.alotted = false;
        }
      })
    this.workers.forEach(worker => {
      worker.worker.postMessage({
        message: "clear"
      });
      worker.active = false;
    });
  }

  async save() {
    // Save downloaded file

    // Add object url
    let bytes: Uint8Array<ArrayBufferLike>[][] = [];
    this.track.segments.forEach(source => bytes.push(source.bytes));

    let objectURL = URL.createObjectURL(new Blob(([] as Uint8Array[]).concat(...bytes)));
    bytes = [];

    // Set progress
    this.progress.eta = 0;
    this.progress.totalBytes = this.progress.doneBytes;
    this.progressMode = 0;

    // Start download
    return browser.downloads.download({
      url: objectURL,
      filename: this.fileName,
    }).then(() => {
      // Revoke URL
      URL.revokeObjectURL(objectURL);
    }).catch(() => {
      // Revoke URL
      URL.revokeObjectURL(objectURL);
    });
  }

  updateProgress(deltaBytes: number = 0, segmentDone: number = 0) {
    if (this.paused)
      return;

    this.progress.doneSegments = 0;
    this.track.segments.forEach((source, i) => {
      if (source.bytes.length > 0) {
        this.progress.segmentsStatus[i] = "complete";
        this.progress.doneSegments++;
      }
      else if (source.alotted) {
        this.progress.segmentsStatus[i] = "processing";
      }
      else {
        this.progress.segmentsStatus[i] = "";
      }
    });

    // Calc bytes
    this.progress.doneBytes += deltaBytes;

    // Calc time
    let deltaTime = (Date.now() - this.progress.startTime) / 1000;
    this.progress.startTime = Date.now();
    this.progress.timeElapsed += deltaTime;

    // Calc speed
    this.progress.avgSpeed = this.progress.doneBytes / this.progress.timeElapsed;

    // Calc percent
    this.progress.percent = this.progressMode == 0 ? this.progress.doneBytes / this.progress.totalBytes : this.progress.doneSegments / this.progress.segmentsStatus.length;
    this.progress.eta = (1 - this.progress.percent) * (this.progress.timeElapsed / this.progress.percent);

    if (this.progress.percent >= 1) {
      this.progress.percent = 1;
    }

    this.emit("progress", this.progress);
  }

  addTrack(name: string) {
    this.tracks.push({
      name: name,
      segments: []
    });

    return this.tracks.length - 1;
  }

  addTrackSegment(trackId: number, segment: Segment) {
    if (trackId >= this.tracks.length) {
      Log(LogType.ERROR, trackId.toString(), "Tried to access uninitialized stream.");
      return;
    }

    this.tracks[trackId].segments.push(segment);
  }

  getStreamNames() {
    return this.tracks.map(s => s.name);
  }
}
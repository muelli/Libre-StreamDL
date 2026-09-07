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
import { Log, LogType, safeFilename } from "../common";
import { ALL_FORMATS, BlobSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } from "mediabunny";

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

interface MUX {
  videoTracks: Track[],
  audioTracks: Track[]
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
  muxTracks: MUX;
  videoTrackSelected: number;
  audioTrackSelected: number;
  referer: string;
  fileName: string;
  paused: boolean;
  fetched: boolean;
  ext?: string;
  workers: { worker: Worker, active: boolean }[];

  get videoTrack(): Track { return this.muxTracks.videoTracks[this.videoTrackSelected] }
  get audioTrack(): Track { return this.muxTracks.audioTracks[this.audioTrackSelected] }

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

    this.muxTracks = {
      videoTracks: [],
      audioTracks: []
    };
    this.videoTrackSelected = 0;
    this.audioTrackSelected = 0;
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
              // Save video or audio track segment bytes
              // segments.length = videoTrackSegments.length + audioTrackSegments.length in that order
              if (e.data.index < this.videoTrack.segments.length)
                this.videoTrack.segments[e.data.index].bytes = e.data.data.bytes;
              else
                this.audioTrack.segments[e.data.index - this.videoTrack.segments.length].bytes = e.data.data.bytes;

              // Free worker
              worker.active = false;

              // Assign next segment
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
      this.fileName = safeFilename(this.fileName);
    }

    this.emit("fetched");
  }

  updateSize() {
    if (this.progressMode == 0) {
      this.emit("size", { size: this.progress.totalBytes, progressMode: this.progressMode });
    }
    else if (this.progressMode == 1) {
      // Set track segments status for selected track
      this.progress.segmentsStatus = new Array(this.muxTracks.videoTracks[this.videoTrackSelected].segments.length + this.muxTracks.audioTracks[this.audioTrackSelected].segments.length);

      // Signal size change
      this.emit("size", { size: this.progress.segmentsStatus.length, progressMode: this.progressMode });
    }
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

    // Iterate through non alotted segments
    for (const source of this.videoTrack.segments.filter(source => !source.alotted)) {
      // Iterate through non active workers
      for (const worker of this.workers.filter(worker => !worker.active)) {
        // Assign segment to worker
        worker.worker.postMessage({
          message: "start",
          index: this.videoTrack.segments.indexOf(source),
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
    // Iterate through non alotted segments
    for (const source of this.audioTrack.segments.filter(source => !source.alotted)) {
      // Iterate through non active workers
      for (const worker of this.workers.filter(worker => !worker.active)) {
        // Assign segment to worker
        worker.worker.postMessage({
          message: "start",
          index: this.videoTrack.segments.length + this.audioTrack.segments.indexOf(source),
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
    if (this.videoTrack.segments.filter(source => source.bytes.length == 0).length == 0 && this.audioTrack.segments.filter(source => source.bytes.length == 0).length == 0)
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
    for (let i = 0; i < this.muxTracks.videoTracks.length; i++) {
      this.muxTracks.videoTracks[i].segments.forEach(source => {
        if (!source.persistent) {
          source.bytes = [];
          source.alotted = false;
        }
      });
    }
    for (let i = 0; i < this.muxTracks.audioTracks.length; i++) {
      this.muxTracks.audioTracks[i].segments.forEach(source => {
        if (!source.persistent) {
          source.bytes = [];
          source.alotted = false;
        }
      });
    }
    this.workers.forEach(worker => {
      worker.worker.postMessage({
        message: "clear"
      });
      worker.active = false;
    });
  }

  trackToBlob(track: Track): Blob {
    // Bytes array
    let bytes: Uint8Array<ArrayBufferLike>[][] = [];

    // Copy segments to bytes array
    track.segments.forEach((source) => {
      // Copy segment
      bytes.push(source.bytes);

      // Clear segment
      source.bytes = [];
      source.alotted = false;
    });

    // Concat bytes array and create blob
    let blob = new Blob(([] as Uint8Array[]).concat(...bytes) as BlobPart[]);

    // Clear bytes array
    bytes = [];

    // Send blob
    return blob;
  }

  async MUX(videoBlob: Blob, audioBlob: Blob) {
    // MUX
    const videoInput = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(videoBlob)
    });
    const audioInput = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(audioBlob)
    });

    const output = new Output({
      format: new Mp4OutputFormat(),
      target: new BufferTarget
    });

    const videoConversion = await Conversion.init({
      input: videoInput, output: output, composable: true, audio: { discard: true }
    });
    const audioConversion = await Conversion.init({
      input: audioInput, output: output, composable: true, video: { discard: true }
    });

    await output.start();
    await Promise.all([videoConversion.execute(), audioConversion.execute()]);
    await output.finalize();

    return new Blob([output.target.buffer as ArrayBuffer], { type: "video/mp4" });
  }

  async save() {
    // Save downloaded file
    let blobURL = ""

    // MUX audio if audio track
    if (this.audioTrack.segments.length > 0)
      blobURL = URL.createObjectURL(await this.MUX(this.trackToBlob(this.videoTrack), this.trackToBlob(this.audioTrack)));

    // Direct video track if no separate audio track
    else
      blobURL = URL.createObjectURL(this.trackToBlob(this.videoTrack));


    // Set progress
    this.progress.eta = 0;
    this.progress.totalBytes = this.progress.doneBytes;
    this.progressMode = 0;


    // Browser downloading
    // Start download
    let downloadId = await browser.downloads.download({
      url: blobURL,
      filename: this.fileName,
    });

    // Download complete function
    function onDownloadsChanged(downloadDelta: Browser.downloads.DownloadDelta) {
      if (downloadDelta.id == downloadId && downloadDelta.state?.current == "complete") {
        // Revoke URL
        URL.revokeObjectURL(blobURL);
        browser.downloads.onChanged.removeListener(onDownloadsChanged);
      }
    };
    browser.downloads.onChanged.addListener(onDownloadsChanged);
  }

  updateProgress(deltaBytes: number = 0, segmentDone: number = 0) {
    if (this.paused)
      return;

    this.progress.doneSegments = 0;
    this.videoTrack.segments.forEach((source, i) => {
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
    this.audioTrack.segments.forEach((source, i) => {
      let j = this.videoTrack.segments.length + i;
      if (source.bytes.length > 0) {
        this.progress.segmentsStatus[j] = "complete";
        this.progress.doneSegments++;
      }
      else if (source.alotted) {
        this.progress.segmentsStatus[j] = "processing";
      }
      else {
        this.progress.segmentsStatus[j] = "";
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

  addVideoTrack(name: string) {
    this.muxTracks.videoTracks.push({
      name: name,
      segments: []
    });

    return this.muxTracks.videoTracks.length - 1;
  }
  addAudioTrack(name: string) {
    this.muxTracks.audioTracks.push({
      name: name,
      segments: []
    });

    return this.muxTracks.audioTracks.length - 1;
  }

  addVideoTrackSegment(trackId: number, segment: Segment) {
    if (trackId >= this.muxTracks.videoTracks.length) {
      Log(LogType.ERROR, trackId.toString(), "Tried to access uninitialized stream.");
      return;
    }

    this.muxTracks.videoTracks[trackId].segments.push(segment);
  }
  addAudioTrackSegment(trackId: number, segment: Segment) {
    if (trackId >= this.muxTracks.audioTracks.length) {
      Log(LogType.ERROR, trackId.toString(), "Tried to access uninitialized stream.");
      return;
    }

    this.muxTracks.audioTracks[trackId].segments.push(segment);
  }

  getVideoStreamNames() {
    return this.muxTracks.videoTracks.map(s => s.name);
  }
  getAudioStreamNames() {
    return this.muxTracks.audioTracks.map(s => s.name);
  }
}
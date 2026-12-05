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
import { hooks } from "../engine/hooks";
import { concatSource, newScratch, removeScratch, scratchDir } from "./Scratch";
import { ALL_FORMATS, Conversion, Input, Mp4OutputFormat, Output, StreamTarget } from "mediabunny";

interface Segment {
  url: string,
  range?: {
    start: number,
    end: number
  },
  /** Assigned when the segment is handed to a worker; names its file in the scratch directory. */
  id?: number,
  alotted: boolean,
  /** The segment is in its scratch file (or in `inline`) and complete. */
  done?: boolean,
  /** Bytes known in advance (no download): e.g. an init segment. */
  inline?: Uint8Array<ArrayBufferLike>,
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
/** Chunk size for the output written to the scratch file (memory used while writing it). */
const WRITE_CHUNK = 4 << 20;
/** Segments remuxed per piece in a long single-input download (see muxChunked). */
const CHUNK_SEGMENTS = 8;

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
  /** Always remux the downloaded segments into an MP4 (HLS: MPEG-TS/ADTS/fMP4 segments are not an MP4 as they are). */
  remux = false;
  private saving = false;
  /** The output was handed to the browser. */
  private finished = false;
  /** Scratch directory (OPFS) of the current download: segment files and the output. */
  private scratch?: string;
  private segmentIds = 0;
  private lastProgressEmit = 0;
  private byId = new Map<number, Segment>();
  workers: { worker: Worker, active: boolean, ack?: () => void }[];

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
  }

  /** Create the fetch workers on first use (the thread count comes from the host's settings). */
  private workersReady?: Promise<void>;
  private ensureWorkers(): Promise<void> {
    return this.workersReady ??= (async () => {
      const settings = await hooks.host.getSettings();
      const threads = Math.max(1, Number(settings.threads) || 4);

      for (let i = 0; i < threads; i++)
        this.workers.push({
          worker: new WorkerModule(), active: false
        });
      this.workers.forEach(worker => {
        worker.worker.onmessage = (e) => {
          switch (e.data.message) {
            case "complete": {
              // The segment is in its file; its id names the file
              worker.active = false;
              const segment = this.byId.get(e.data.index);
              if (segment) {
                segment.done = true;
                this.startWorkers();
              }
              break;
            }
            case "progress":
              this.updateProgress(e.data.data.deltaBytes, e.data.data.segmentDone);
              break;
            case "interrupt":
              this.interruptDownload();
              break;
            case "cleared":
              worker.ack?.();
              worker.ack = undefined;
              break;
          }
        }
      });
    })();
  }

  emit(event: string, args?: any) {
    this.emitter.emit(event, args);
  }

  async fetch(tabTitle?: string) {
    if (tabTitle) {
      this.fileName =
        tabTitle
          .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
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

  async start() {
    // Set start time
    this.progress.startTime = Date.now();
    this.progress.doneBytes = 0;
    this.progress.doneSegments = 0;
    this.paused = false;
    this.finished = false;

    try {
      await this.ensureWorkers();
      this.scratch ??= await newScratch();
      await hooks.host.setReferer(this.requestUrls(), this.referer);
    } catch (e: any) {
      Log(LogType.ERROR, "#loader", "start failed: " + (e?.message ?? e));
      this.interruptDownload();
      return;
    }
    this.startWorkers();
  }

  /** Every URL this loader will fetch (to prepare the Referer for them). */
  requestUrls(): string[] {
    const urls: string[] = [];
    for (const t of [...this.muxTracks.videoTracks, ...this.muxTracks.audioTracks])
      for (const seg of t.segments)
        if (seg.url.startsWith("http"))
          urls.push(seg.url);
    return urls;
  }

  /** URLs that belong to this item and must not be listed as separate downloads. */
  claimedUrls(): string[] {
    return this.requestUrls();
  }

  startWorkers() {
    if (this.paused || !this.scratch)
      return;

    // Hand the segments that have no worker yet to the free workers: video first, then audio
    const pending = [...this.videoTrack.segments, ...this.audioTrack.segments].filter(s => !s.alotted);
    for (const source of pending) {
      const worker = this.workers.find(w => !w.active);
      if (!worker)
        break;
      source.id = ++this.segmentIds;
      this.byId.set(source.id, source);
      worker.worker.postMessage({
        message: "start",
        index: source.id,
        url: source.url,
        referer: this.referer,
        range: source.range,
        dir: this.scratch,
        file: source.id + ".seg",
        // HLS audio segments carry an ID3 timestamp tag each; the tag is dropped while writing
        strip: /\.(aac|mp3)(\?|#|$)/i.test(source.url)
      });
      source.alotted = true;
      worker.active = true;
      this.emit("started");
    }

    // Update progress
    this.updateProgress();

    // Save the output once every segment of the selected tracks is complete
    const complete = (t: Track) => t.segments.every(s => s.done || s.inline !== undefined);
    if (!this.saving && !this.finished && complete(this.videoTrack) && complete(this.audioTrack)) {
      this.saving = true;
      this.save().then(async () => {
        this.finished = true;
        // The browser has the file: the scratch files are no longer needed
        await this.release();

        // Emit completed event
        this.emit("completed");
      }).catch((e: any) => {
        // DOMExceptions have an empty stack in Firefox: name and message say what happened
        Log(LogType.ERROR, "#loader", "save failed: " + [e?.name, e?.message, e?.stack].filter(Boolean).join(" | ") || String(e));
        this.interruptDownload();
      }).finally(() => { this.saving = false; });
    }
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
    // Pause workers, save what is complete, then delete the scratch files
    this.pause();
    this.save()
      .catch((e: any) => Log(LogType.WARN, "#loader", "stop: nothing saved: " + (e?.message ?? e)))
      .finally(async () => {
        await this.release();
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
    // Pause workers, delete the download and emit error
    this.pause();
    void this.release();
    this.emit("error");
  }

  /** The item is removed from the list: stop and delete what it holds on disk. */
  discard() {
    this.pause();
    void this.release();
  }

  /**
   * Forget the download's segments and delete its scratch directory. The workers close their files first, so
   * the directory can be removed.
   */
  async release() {
    const name = this.scratch;
    this.scratch = undefined;
    this.byId.clear();
    for (const t of [...this.muxTracks.videoTracks, ...this.muxTracks.audioTracks])
      for (const s of t.segments)
        if (!s.persistent) {
          s.alotted = false;
          s.done = false;
          s.id = undefined;
        }

    await Promise.all(this.workers.map(worker => new Promise<void>(resolve => {
      const timer = setTimeout(resolve, 5000);
      worker.ack = () => { clearTimeout(timer); resolve(); };
      worker.active = false;
      worker.worker.postMessage({
        message: "clear"
      });
    })));
    if (name)
      await removeScratch(name);
  }

  /** The segments of a track in order, as parts of one file: segment files, or the bytes known in advance. */
  private async partsOf(track: Track): Promise<Blob[]> {
    const parts: Blob[] = [];
    const dir = this.scratch ? await scratchDir(this.scratch) : undefined;
    for (const s of track.segments) {
      if (s.inline !== undefined)
        parts.push(new Blob([s.inline as BlobPart]));
      else if (s.done && s.id !== undefined && dir)
      {
        const file = await (await dir.getFileHandle(s.id + ".seg")).getFile();
        this.fileOf.set(file, s.id + ".seg");
        parts.push(file);
      }
    }
    return parts;
  }
  /** Scratch file name of each segment Blob made by partsOf (the chunked remux deletes the files it is done with). */
  private fileOf = new WeakMap<Blob, string>();

  private streamTarget(writable: FileSystemWritableFileStream): StreamTarget {
    // Writes are awaited one at a time (highWaterMark 1): no queue of unwritten chunks builds up in memory
    return new StreamTarget(new WritableStream<any>({
      write: (chunk) => writable.write(chunk),
      close: () => writable.close(),
      abort: (reason) => writable.abort(reason)
    }, { highWaterMark: 1 }), { chunked: true, chunkSize: WRITE_CHUNK });
  }

  /**
   * Remux a long single input piece by piece: every CHUNK_SEGMENTS segments get their own Input and Output (a
   * fragmented MP4 in a temporary file), so what the remux holds in memory is freed after each piece. The pieces
   * are then joined: the first one's header (ftyp+moov) and every piece's moof/mdat fragments, renumbered.
   * Fragments carry absolute timestamps, so the pieces line up without further work.
   */
  private async muxChunked(parts: Blob[], writable: FileSystemWritableFileStream) {
    const dir = await scratchDir(this.scratch!);
    let seq = 1;
    let origin = 0;    // input timestamp that is 0 in the output
    let elapsed = 0;   // length of the output so far
    for (let i = 0, k = 0; i < parts.length; i += CHUNK_SEGMENTS, k++) {
      const name = "chunk-" + k + ".mp4";
      const handle = await dir.getFileHandle(name, { create: true });
      {
        const w: FileSystemWritableFileStream = await handle.createWritable();
        const output = new Output({ format: new Mp4OutputFormat({ fastStart: "fragmented" }), target: this.streamTarget(w) });
        const input = new Input({ formats: ALL_FORMATS, source: concatSource(parts.slice(i, i + CHUNK_SEGMENTS)) });
        try {
          // Conversion starts every output at the input's first timestamp. To keep one timeline across the pieces,
          // each piece is trimmed from the stream's origin instead (a piece that starts before where the last one
          // ended, a timestamp restart, continues the timeline instead).
          const first = await input.getFirstTimestamp();
          if (k === 0)
            origin = first;
          else if (first - origin < elapsed - 1)
            origin = first - elapsed;
          const conversion = await Conversion.init({ input, output, trim: { start: origin } });
          if (!conversion.isValid)
            throw new Error("remux: nothing to convert");
          await conversion.execute();
          elapsed = (await input.computeDuration()) - origin;
        } finally {
          input.dispose();   // frees the demuxer's caches; without it each piece's data stays in memory
        }
      }
      seq = await this.appendFragments(await handle.getFile(), writable, k === 0, seq);
      await dir.removeEntry(name);
      // The piece is joined: its segment files are not needed any more. This keeps disk use (OPFS quota, notably
      // Firefox's) to the segments still to do plus the output, instead of all segments plus the output.
      for (const p of parts.slice(i, i + CHUNK_SEGMENTS)) {
        const file = this.fileOf.get(p);
        if (file)
          await dir.removeEntry(file).catch(() => { });
      }
    }
    await writable.close();
  }

  /** Append a fragmented MP4 to `writable`: with its header when `first`, without mfra; moof sequence numbers continue from `seq`. */
  private async appendFragments(file: Blob, writable: FileSystemWritableFileStream, first: boolean, seq: number): Promise<number> {
    let pos = 0;
    while (pos < file.size) {
      const head = new DataView(await file.slice(pos, pos + 16).arrayBuffer());
      let size = head.getUint32(0);
      const type = String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7));
      if (size === 1)
        size = Number(head.getBigUint64(8));
      else if (size === 0)
        size = file.size - pos;
      if (type === "moof") {
        // moof > mfhd > sequence_number (at offset 8 + 8 + 4)
        const bytes = new Uint8Array(await file.slice(pos, pos + size).arrayBuffer());
        new DataView(bytes.buffer).setUint32(20, seq++);
        await writable.write(bytes);
      } else if (type === "mdat" || (first && (type === "ftyp" || type === "moov"))) {
        for (let o = 0; o < size; o += WRITE_CHUNK)
          await writable.write(new Uint8Array(await file.slice(pos + o, pos + Math.min(o + WRITE_CHUNK, size)).arrayBuffer()));
      }
      pos += size;
    }
    return seq;
  }

  /** Remux one or two inputs (separate video and audio) into one MP4 written to `writable`. */
  async MUX(videoParts: Blob[], audioParts: Blob[] | null, writable: FileSystemWritableFileStream) {
    if (!audioParts && videoParts.length > CHUNK_SEGMENTS)
      return this.muxChunked(videoParts, writable);

    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),   // moov at the end: 'reserve' needs maximumPacketCount, which Conversion does not give
      target: this.streamTarget(writable)
    });

    if (audioParts) {
      const videoInput = new Input({ formats: ALL_FORMATS, source: concatSource(videoParts) });
      const audioInput = new Input({ formats: ALL_FORMATS, source: concatSource(audioParts) });
      const videoConversion = await Conversion.init({
        input: videoInput, output: output, composable: true, audio: { discard: true }
      });
      const audioConversion = await Conversion.init({
        input: audioInput, output: output, composable: true, video: { discard: true }
      });
      Log(LogType.TRACE, "#mux", "video+audio, discarded: " + JSON.stringify([...videoConversion.discardedTracks, ...audioConversion.discardedTracks].map(t => t.reason)));
      await output.start();
      await Promise.all([videoConversion.execute(), audioConversion.execute()]);
      // Composable conversions leave finalizing to us; finalize() closes the writable
      await output.finalize();
    } else {
      const input = new Input({ formats: ALL_FORMATS, source: concatSource(videoParts) });
      const conversion = await Conversion.init({ input, output });
      Log(LogType.TRACE, "#mux", "single input, discarded: " + JSON.stringify(conversion.discardedTracks.map(t => t.reason)));
      if (!conversion.isValid)
        throw new Error("remux: nothing to convert");
      await conversion.execute();
    }
  }

  /** Copy the parts one after another into `writable` (no remux). */
  private async copyParts(parts: Blob[], writable: FileSystemWritableFileStream) {
    let at = 0;
    for (const p of parts) {
      for (let o = 0; o < p.size; o += WRITE_CHUNK) {
        const data = new Uint8Array(await p.slice(o, Math.min(o + WRITE_CHUNK, p.size)).arrayBuffer());
        await writable.write({ type: "write", position: at + o, data });
      }
      at += p.size;
    }
    await writable.close();
  }

  async save() {
    // Save downloaded file: write it to the scratch directory, then hand the browser a URL for that file
    if (!this.scratch)
      throw new Error("nothing downloaded");
    const hasAudio = this.audioTrack && this.audioTrack.segments.length > 0;
    const videoParts = await this.partsOf(this.videoTrack);
    const audioParts = hasAudio ? await this.partsOf(this.audioTrack) : [];
    const dir = await scratchDir(this.scratch);
    const outHandle = await dir.getFileHandle("output.mp4", { create: true });
    const writable: FileSystemWritableFileStream = await outHandle.createWritable();
    try {
      if (this.remux || audioParts.length > 0)
        await this.MUX(videoParts, audioParts.length > 0 ? audioParts : null, writable);
      else
        await this.copyParts(videoParts, writable);
    } catch (e) {
      await writable.abort().catch(() => { });
      throw e;
    }

    // Set progress
    this.progress.eta = 0;
    this.progress.totalBytes = this.progress.doneBytes;
    this.progressMode = 0;

    // Browser downloading; resolves when the file is on disk
    const blobURL = URL.createObjectURL(await outHandle.getFile());
    try {
      await hooks.host.saveBlob(blobURL, this.fileName);
    } finally {
      URL.revokeObjectURL(blobURL);
    }
  }

  updateProgress(deltaBytes: number = 0, segmentDone: number = 0) {
    if (this.paused)
      return;

    this.progress.doneSegments = 0;
    this.videoTrack.segments.forEach((source, i) => {
      if (source.done || source.inline !== undefined) {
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
      if (source.done || source.inline !== undefined) {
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

    // One message per chunk is far too many for the browser's message channel; a few per second is enough
    const now = Date.now();
    if (now - this.lastProgressEmit >= PROGRESS_UPDATE_INTERVAL || this.progress.percent >= 1) {
      this.lastProgressEmit = now;
      this.emit("progress", this.progress);
    }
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

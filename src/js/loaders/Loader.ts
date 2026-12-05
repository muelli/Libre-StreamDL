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
import { Log, LogType, safeFetch, safeFilename } from "../common";
import { hooks } from "../engine/hooks";
import { concatSource, newScratch, removeScratch, scratchDir } from "./Scratch";
import { mergeWebVtt } from "./webvtt";
import { ALL_FORMATS, Conversion, Input, Mp4OutputFormat, Output, StreamTarget } from "mediabunny";

export interface Segment {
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
  persistent?: boolean,
  /** Seconds (HLS EXTINF, DASH), when the playlist says: the chunked remux groups video and audio segments by time.
   * Only media segments have one (an init segment never does). */
  duration?: number,
  /** The timeline may restart here (first media segment of a later DASH Period, HLS EXT-X-DISCONTINUITY): the remux
   * starts a new piece. */
  discontinuity?: boolean,
  /** AES-128-CBC encrypted (HLS EXT-X-KEY METHOD=AES-128): key URL and IV; the worker decrypts while writing. */
  key?: { uri: string, iv: Uint8Array },
  /** HLS media sequence number (a live playlist is refreshed by it). */
  seq?: number
};

export interface Track {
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
/** Video segments remuxed per piece in a long download (see muxChunked). */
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

  /** Subtitle renditions (segmented WebVTT), saved next to the video as one .vtt; -1: none chosen. */
  subtitleTracks: Track[] = [];
  subtitleSelected = -1;
  /** Input timestamp (seconds) that became 0 in the output video (subtitle times are shifted by it). */
  protected videoOrigin = 0;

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
              Log(LogType.ERROR, "#loader", "segment failed: " + e.data.data?.url + ": " + e.data.data?.error);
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
        for (const u of [seg.url, seg.key?.uri])
          if (u?.startsWith("http"))
            urls.push(u);
    for (const t of this.subtitleTracks)
      for (const seg of t.segments)
        if (seg.url.startsWith("http"))
          urls.push(seg.url);
    return [...new Set(urls)];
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
        strip: /\.(aac|mp3)(\?|#|$)/i.test(source.url),
        key: source.key
      });
      source.alotted = true;
      worker.active = true;
      this.emit("started");
    }

    // Update progress
    this.updateProgress();

    // Save the output once every segment of the selected tracks is complete
    const complete = (t: Track) => t.segments.every(s => s.done || s.inline !== undefined);
    if (!this.saving && !this.finished && !this.isOpen() && complete(this.videoTrack) && complete(this.audioTrack)) {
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

  /** More segments may still come (a live playlist being recorded): not complete yet. */
  isOpen(): boolean {
    return false;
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
      let part: Blob | undefined;
      if (s.inline !== undefined)
        part = new Blob([s.inline as BlobPart]);
      else if (s.done && s.id !== undefined && dir)
      {
        const file: Blob = await (await dir.getFileHandle(s.id + ".seg")).getFile();
        this.fileOf.set(file, s.id + ".seg");
        part = file;
      }
      if (!part)
        continue;
      parts.push(part);
      if (s.duration !== undefined)
        this.durationOf.set(part, s.duration);
      if (s.discontinuity)
        this.breaks.add(part);
    }
    return parts;
  }
  /** Segment Blobs where the timeline may restart (Segment.discontinuity). */
  private breaks = new WeakSet<Blob>();
  /** Scratch file name of each segment Blob made by partsOf (the chunked remux deletes the files it is done with). */
  private fileOf = new WeakMap<Blob, string>();
  /** Playlist duration of each segment Blob made by partsOf, when known. */
  private durationOf = new WeakMap<Blob, number>();

  private streamTarget(writable: FileSystemWritableFileStream): StreamTarget {
    // Writes are awaited one at a time (highWaterMark 1): no queue of unwritten chunks builds up in memory
    return new StreamTarget(new WritableStream<any>({
      write: (chunk) => writable.write(chunk),
      close: () => writable.close(),
      abort: (reason) => writable.abort(reason)
    }, { highWaterMark: 1 }), { chunked: true, chunkSize: WRITE_CHUNK });
  }

  /** An fMP4 init segment (ftyp/moov first) is needed in front of every piece of its track, not remuxed on its own. */
  private async isInit(part: Blob): Promise<boolean> {
    if (part.size < 8 || this.durationOf.has(part))   // a media segment (it has a duration), even when it is a whole MP4 file
      return false;
    const b = new Uint8Array(await part.slice(4, 8).arrayBuffer());
    const type = String.fromCharCode(...b);
    return type === "ftyp" || type === "moov";
  }

  /**
   * A track's media segments, each with the init segment in force for it (if any), its start in seconds (NaN:
   * unknown), whether the timeline may restart at it, and its period (number of such restarts before it).
   */
  private async unitsOf(parts: Blob[]) {
    const units: { part: Blob, init?: Blob, start: number, brk: boolean, period: number }[] = [];
    let init: Blob | undefined;
    let t = 0;
    let period = 0;
    for (const part of parts) {
      if (await this.isInit(part)) {
        init = part;
        continue;
      }
      const brk = units.length > 0 && this.breaks.has(part);
      if (brk)
        period++;
      units.push({ part, init, start: t, brk, period });
      t += this.durationOf.get(part) ?? NaN;
    }
    return units;
  }

  /** One piece of a track: its segments, each run of them preceded by its init segment (fMP4). */
  private pieceSource(units: { part: Blob, init?: Blob }[]) {
    const blobs: Blob[] = [];
    let init: Blob | undefined;
    for (const u of units) {
      if (u.init && u.init !== init)
        blobs.push(u.init);
      init = u.init;
      blobs.push(u.part);
    }
    return concatSource(blobs);
  }

  /**
   * Remux a long download piece by piece, so that what the remux holds in memory is freed after each piece. Every
   * CHUNK_SEGMENTS video segments make a piece; with separate audio, the audio segments of the same time span (by
   * playlist durations; by share of the count when those are unknown) go into the same piece. Each piece gets its
   * own Input(s) and one Output (a fragmented MP4 in a temporary file). The pieces are then joined: the first one's
   * header (ftyp+moov, which has every track) and every piece's moof/mdat fragments, renumbered. fMP4 tracks get
   * their init segment in front of every piece.
   *
   * Timeline: Conversion starts every output at the input's first timestamp. To keep one timeline across the pieces,
   * each track of each piece is trimmed from that track's origin instead (the input timestamp that is 0 in the
   * output). A piece that starts before where the track's last piece ended (a timestamp restart, or ADTS audio,
   * whose timestamps start at 0 in every piece) continues the timeline instead. As in the unchunked remux, video and
   * audio each start at 0.
   *
   * A segment marked as a discontinuity (a later DASH Period) always starts a new piece, and its audio goes with
   * the video of the same period; each track's timeline continues exactly where it ended (whatever the timestamps
   * of the new period are).
   */
  private async muxChunked(videoParts: Blob[], audioParts: Blob[] | null, writable: FileSystemWritableFileStream) {
    const dir = await scratchDir(this.scratch!);
    const video = await this.unitsOf(videoParts);
    const audio = audioParts ? await this.unitsOf(audioParts) : [];
    const timed = video.every(u => !isNaN(u.start)) && audio.every(u => !isNaN(u.start));
    // per track (video, audio): input timestamp that is 0 in the output, and the output length so far
    const origin = [0, 0];
    const elapsed = [0, 0];
    let seq = 1;
    let a = 0;   // next audio unit
    for (let i = 0, k = 0; i < video.length; k++) {
      let end = Math.min(i + CHUNK_SEGMENTS, video.length);
      for (let j = i + 1; j < end; j++)
        if (video[j].brk) {
          end = j;
          break;
        }
      const v = video.slice(i, end);
      const period = video[i].period;
      const brk = k > 0 && video[i].brk;
      i = end;
      let aEnd = audio.length;
      if (end < video.length) {
        if (video[end].period !== period) {
          aEnd = a;
          while (aEnd < audio.length && audio[aEnd].period <= period)
            aEnd++;
        } else if (timed) {
          aEnd = a;
          while (aEnd < audio.length && audio[aEnd].period <= period && audio[aEnd].start < video[end].start)
            aEnd++;
        } else
          aEnd = Math.round(end * audio.length / video.length);
      }
      const au = audio.slice(a, aEnd);
      a = aEnd;

      const name = "chunk-" + k + ".mp4";
      const handle = await dir.getFileHandle(name, { create: true });
      {
        const w: FileSystemWritableFileStream = await handle.createWritable();
        const output = new Output({ format: new Mp4OutputFormat({ fastStart: "fragmented" }), target: this.streamTarget(w) });
        const inputs: Input[] = [];
        try {
          // video first (or the single input): track ids follow the order the tracks are added, and every piece must
          // use the ids of the first piece's moov
          const jobs: { input: Input, track: number, options: any }[] = [];
          const vInput = new Input({ formats: ALL_FORMATS, source: this.pieceSource(v) });
          inputs.push(vInput);
          jobs.push({ input: vInput, track: 0, options: audioParts ? { audio: { discard: true } } : {} });
          if (audioParts && au.length > 0) {
            const aInput = new Input({ formats: ALL_FORMATS, source: this.pieceSource(au) });
            inputs.push(aInput);
            jobs.push({ input: aInput, track: 1, options: { video: { discard: true } } });
          }
          // With two inputs, the timing of each input is that of the track it contributes (the video input may carry
          // audio that is discarded); a single input is timed as a whole, as Conversion does
          const tracksOf = async (job: { input: Input, track: number }) => {
            if (!audioParts)
              return undefined;
            const track = job.track === 0 ? await job.input.getPrimaryVideoTrack() : await job.input.getPrimaryAudioTrack();
            return track ? [track] : undefined;
          };
          const conversions: Conversion[] = [];
          for (const job of jobs) {
            const t = job.track;
            const first = await job.input.getFirstTimestamp(await tracksOf(job));
            if (k === 0) {
              origin[t] = first;
              if (t === 0)
                this.videoOrigin = first;
            }
            else if (brk || first - origin[t] < elapsed[t] - 1)
              origin[t] = first - elapsed[t];
            const conversion = await Conversion.init({
              input: job.input, output, trim: { start: origin[t] }, composable: jobs.length > 1, ...job.options
            });
            if (!conversion.isValid)
              throw new Error("remux: nothing to convert");
            conversions.push(conversion);
          }
          if (conversions.length > 1) {
            await output.start();
            await Promise.all(conversions.map(c => c.execute()));
            // Composable conversions leave finalizing to us; finalize() closes the writable
            await output.finalize();
          } else
            await conversions[0].execute();
          for (const job of jobs)
            elapsed[job.track] = (await job.input.computeDuration(await tracksOf(job))) - origin[job.track];
        } finally {
          for (const input of inputs)
            input.dispose();   // frees the demuxer's caches; without it each piece's data stays in memory
        }
      }
      seq = await this.appendFragments(await handle.getFile(), writable, k === 0, seq);
      await dir.removeEntry(name);
      // The piece is joined: its segment files are not needed any more (init segments are, by the next pieces).
      // This keeps disk use (OPFS quota, notably Firefox's) to the segments still to do plus the output, instead of
      // all segments plus the output.
      for (const u of [...v, ...au]) {
        const file = this.fileOf.get(u.part);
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
    if (videoParts.length > CHUNK_SEGMENTS || [...videoParts, ...(audioParts ?? [])].some(p => this.breaks.has(p)))
      return this.muxChunked(videoParts, audioParts, writable);

    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),   // moov at the end: 'reserve' needs maximumPacketCount, which Conversion does not give
      target: this.streamTarget(writable)
    });

    if (audioParts) {
      const videoInput = new Input({ formats: ALL_FORMATS, source: concatSource(videoParts) });
      const audioInput = new Input({ formats: ALL_FORMATS, source: concatSource(audioParts) });
      const vt = await videoInput.getPrimaryVideoTrack();
      this.videoOrigin = await videoInput.getFirstTimestamp(vt ? [vt] : undefined);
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
      this.videoOrigin = await input.getFirstTimestamp();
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
    await this.saveSubtitles();
  }

  /**
   * The chosen subtitle rendition: its WebVTT segments fetched (small text, one after another), merged into one
   * file with cue times on the video's timeline, saved as <name>.<language>.vtt next to the video.
   */
  private async saveSubtitles() {
    const track = this.subtitleTracks[this.subtitleSelected];
    if (!track || track.segments.length === 0)
      return;
    const texts: string[] = [];
    for (const s of track.segments)
      texts.push(await (await safeFetch(s.url, this.referer)).text());
    const vtt = mergeWebVtt(texts, this.remux ? this.videoOrigin : 0);
    const tag = safeFilename(track.name.replace(/\s+/g, "_")).replace(/\.+$/, "") || "sub";
    const name = this.fileName.replace(/\.[^.\/]*$/, "") + "." + tag + ".vtt";
    const url = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
    try {
      await hooks.host.saveBlob(url, name);
    } finally {
      URL.revokeObjectURL(url);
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
  getSubtitleNames() {
    return this.subtitleTracks.map(s => s.name);
  }
}

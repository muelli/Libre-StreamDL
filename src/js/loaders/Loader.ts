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

import { EventEmitter } from "eventemitter3";
import WorkerModule from "./SegmentWorker?worker";
import { Log, LogType, errorText, safeFetch, safeFilename } from "../common";
import { hooks } from "../engine/hooks";
import { concatSource, newScratch, removeScratch, scratchDir } from "./Scratch";
import { mergeWebVtt } from "./webvtt";
import { DEFAULT_TEMPLATE, fileNameFrom } from "../filename";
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
  seq?: number,
  /** Bytes received so far for this segment (progress), and its size once complete. */
  got?: number,
  bytes?: number,
  /** Failed fetches of this segment in the current download (it is retried a few times). */
  attempts?: number
};

export interface Track {
  name: string,
  segments: Segment[],
  /** Bits per second the playlist/manifest announces (HLS AVERAGE-BANDWIDTH/BANDWIDTH, DASH @bandwidth): a size
   * estimate before anything is downloaded. */
  bandwidth?: number
}

/** What the popup shows about a download's progress. Times in seconds, sizes in bytes; NaN (null in JSON): unknown. */
export interface Progress {
  percent: number;
  /** Exact size of a plain file from its headers (-1 unknown); 0 for streams (see `size`). */
  totalBytes: number;
  /** Best guess of the whole download's size: exact for files, else from the bytes per second of media of the
   * segments done so far (before that: the announced bandwidth). */
  size: number;
  sizeExact: boolean;
  doneBytes: number;
  doneSegments: number;
  totalSegments: number;
  /** Media time downloaded / in total (video track; NaN when the playlist gives no durations). */
  doneSeconds: number;
  totalSeconds: number;
  /** Bytes per second over the last few seconds, and the time left at that speed. */
  speed: number;
  avgSpeed: number;
  eta: number;
  timeElapsed: number;
  startTime: number;
  /** "download" (fetching), "mux" (writing the MP4), "save" (the browser writes the file), "" otherwise. */
  phase: string;
  /** Share of the remux done (chunked remux), NaN when not known. */
  muxPercent: number;
  segmentsStatus: string[];
}

/** A cancel or remove interrupted the download (not an error to report). */
class Cancelled extends Error {
  constructor() { super("cancelled"); this.name = "AbortError"; }
}

interface MUX {
  videoTracks: Track[],
  audioTracks: Track[]
}

const PROGRESS_UPDATE_INTERVAL = 500;
/** A failed segment is fetched again this many times (after 1 s, 2 s) before the download fails. */
const SEGMENT_RETRIES = 2;
/** Speed is measured over this window (ms). */
const SPEED_WINDOW = 5000;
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
  progress: Progress;
  /** Why the last download failed (shown in the popup), "" when it did not. */
  error = "";
  /** Id of the browser download of the saved file (downloads.show). */
  downloadId?: number;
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
  /** The running save (remux and hand-over), so a cancel can wait for it to stop. */
  private saveRun?: Promise<void>;
  /** Cancelled or removed: work in progress stops at the next check, nothing more is reported. */
  private aborted = false;
  /** (time, doneBytes) samples for the speed. */
  private samples: [number, number][] = [];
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

  /** The URL the item was found at (file name template: {host}). */
  sourceUrl: string;

  constructor(source: string, referer: string | undefined, ext?: string) {
    this.emitter = new EventEmitter();
    this.sourceUrl = source;

    // Progress metrics
    this.progressMode = ProgressMode.BYTES;
    this.progressTimer;
    this.progress = {
      percent: 0,
      totalBytes: 0,
      size: NaN,
      sizeExact: false,
      doneBytes: 0,
      doneSegments: 0,
      totalSegments: 0,
      doneSeconds: NaN,
      totalSeconds: NaN,
      speed: 0,
      eta: NaN,
      timeElapsed: 0,
      avgSpeed: 0,
      startTime: 0,
      phase: "",
      muxPercent: NaN,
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
                segment.bytes = segment.got = e.data.data?.raw ?? segment.got;
                this.startWorkers();
              }
              break;
            }
            case "progress": {
              const segment = this.byId.get(e.data.index);
              if (segment)
                segment.got = e.data.data.segmentDone;   // bytes of this segment so far (a restart of it counts from 0 again)
              this.updateProgress();
              break;
            }
            case "interrupt":
              worker.active = false;
              this.segmentFailed(this.byId.get(e.data.index), String(e.data.data?.error ?? "unknown error"), e.data.data?.url);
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
    let template = DEFAULT_TEMPLATE;
    try {
      template = String((await hooks.host.getSettings() as any).filenameTemplate || DEFAULT_TEMPLATE);
    } catch { }
    this.fileName = fileNameFrom(template, this.fileName, tabTitle, this.referer || this.sourceUrl);
    this.emit("fetched");
  }

  updateSize() {
    if (this.progressMode == 0) {
      this.computeProgress();
      this.emit("size", { size: this.progress.totalBytes, progressMode: this.progressMode });
    }
    else if (this.progressMode == 1) {
      // Set track segments status for selected track
      this.progress.segmentsStatus = new Array(this.muxTracks.videoTracks[this.videoTrackSelected].segments.length + (this.audioTrack?.segments.length ?? 0));
      this.computeProgress();

      // Signal size change
      this.emit("size", { size: this.progress.segmentsStatus.length, progressMode: this.progressMode });
    }
  }

  async start() {
    // Set start time
    this.progress.startTime = Date.now();
    this.progress.timeElapsed = 0;
    this.progress.phase = "download";
    this.progress.muxPercent = NaN;
    this.paused = false;
    this.finished = false;
    this.aborted = false;
    this.error = "";
    this.downloadId = undefined;
    this.samples = [];
    this.resetSegments();
    this.progress.speed = this.progress.avgSpeed = 0;
    this.computeProgress();   // from zero (a restart after a finished download shows the new one at once)

    try {
      await this.ensureWorkers();
      this.scratch ??= await newScratch();
      await hooks.host.setReferer(this.requestUrls(), this.referer);
    } catch (e: any) {
      Log(LogType.ERROR, "#loader", "start failed: " + (e?.message ?? e));
      this.interruptDownload("Could not start: " + errorText(e));
      return;
    }
    if (this.aborted)
      return;
    this.computeProgress();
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
    const complete = (t: Track) => !t || t.segments.every(s => s.done || s.inline !== undefined);
    if (!this.saving && !this.finished && !this.aborted && !this.isOpen() && complete(this.videoTrack) && complete(this.audioTrack)) {
      this.saving = true;
      this.saveRun = this.save().then(async () => {
        this.finished = true;
        // The browser has the file: the scratch files are no longer needed
        await this.release();

        // Emit completed event
        this.emit("completed");
      }).catch((e: any) => {
        if (this.aborted)
          return;   // cancelled or removed: whoever did that cleans up
        // DOMExceptions have an empty stack in Firefox: name and message say what happened
        Log(LogType.ERROR, "#loader", "save failed: " + [e?.name, e?.message, e?.stack].filter(Boolean).join(" | ") || String(e));
        this.interruptDownload(/QuotaExceeded/i.test(e?.name + e?.message) ? "Not enough storage for the temporary files (" + errorText(e) + ")"
          : "Saving failed: " + errorText(e));
      }).finally(() => { this.saving = false; });
    }
  }

  /** A worker gave up on a segment: fetch it again a couple of times, then fail the download. */
  private segmentFailed(segment: Segment | undefined, error: string, url?: string) {
    if (this.paused || this.aborted || !this.scratch)
      return;
    if (segment && (segment.attempts ?? 0) < SEGMENT_RETRIES) {
      segment.attempts = (segment.attempts ?? 0) + 1;
      Log(LogType.WARN, "#loader", `segment failed (${error}), retry ${segment.attempts} of ${SEGMENT_RETRIES}: ${url}`);
      if (segment.id !== undefined)
        this.byId.delete(segment.id);
      segment.alotted = false;
      segment.got = 0;
      segment.id = undefined;
      setTimeout(() => this.startWorkers(), 1000 * segment.attempts);
      this.startWorkers();   // other segments go on meanwhile
      return;
    }
    Log(LogType.ERROR, "#loader", "segment failed: " + url + ": " + error);
    this.interruptDownload((segment ? this.segmentLabel(segment) + " failed: " : "Download failed: ") + error + (url ? " (" + url + ")" : ""));
  }

  /** "Segment 3 of 40" / "Audio segment 2 of 20"; "Download" for a plain file. */
  private segmentLabel(segment: Segment): string {
    for (const [track, kind] of [[this.videoTrack, "Segment"], [this.audioTrack, "Audio segment"]] as const) {
      const i = track?.segments.indexOf(segment) ?? -1;
      if (i >= 0)
        return track.segments.length === 1 && kind === "Segment" ? "Download" : `${kind} ${i + 1} of ${track.segments.length}`;
    }
    return "A segment";
  }

  /** More segments may still come (a live playlist being recorded): not complete yet. */
  isOpen(): boolean {
    return false;
  }

  /** Stop the workers (their requests are aborted); what they wrote so far is kept. */
  private halt() {
    this.workers.forEach(worker => worker.worker.postMessage({
      message: "pause"
    }));
    this.paused = true;
    this.samples = [];
    this.progress.speed = this.progress.avgSpeed = 0;
    this.progress.eta = NaN;
  }

  pause() {
    // The remux runs on its own: nothing to pause there
    if (this.saving || this.finished)
      return;
    this.halt();
    this.emit("progress", this.publicProgress());
    this.emit("paused");
  }

  stop() {
    // Pause workers, save what is complete, then delete the scratch files
    if (this.saving)
      return;   // already saving everything
    this.halt();
    this.saving = true;
    this.saveRun = this.save()
      .catch((e: any) => { if (!this.aborted) Log(LogType.WARN, "#loader", "stop: nothing saved: " + (e?.message ?? e)); })
      .finally(async () => {
        this.saving = false;
        if (this.aborted)
          return;
        this.finished = true;
        await this.release();
        this.emit("stopped");
      });
  }

  resume() {
    // Resume new segment loading and resume workers
    this.progress.startTime = Date.now();
    this.samples = [];
    this.paused = false;
    this.workers.forEach(worker => worker.worker.postMessage({
      message: "resume"
    }));
    this.emit("started");
    // workers that were idle when paused (or finished their segment meanwhile) get new segments
    this.startWorkers();
  }

  interruptDownload(reason?: string) {
    // Pause workers, delete the download and emit error
    this.halt();
    this.error = reason || this.error || "Download failed";
    this.progress.phase = "";
    void this.release();
    this.emit("error", this.error);
  }

  /**
   * Abort the download and delete what it wrote; the item goes back to where it was before it started. Requests
   * in flight are aborted, a remux in progress stops at its next step; resolves once the scratch files are gone.
   */
  async cancel() {
    this.aborted = true;
    this.halt();
    await this.saveRun?.catch(() => { });
    await this.release();
    this.progress.phase = "";
    this.progress.doneBytes = 0;
    this.progress.percent = 0;
    this.error = "";
    this.computeProgress();
    this.emit("cancelled");
  }

  /** The item is removed from the list: stop and delete what it holds on disk. */
  discard() {
    this.aborted = true;
    this.halt();
    void (async () => {
      await this.saveRun?.catch(() => { });
      await this.release();
      for (const w of this.workers)
        w.worker.terminate();
      this.workers = [];
    })();
  }

  private checkAborted() {
    if (this.aborted)
      throw new Cancelled();
  }

  /** Forget what the segments of the last download did. */
  private resetSegments() {
    for (const t of [...this.muxTracks.videoTracks, ...this.muxTracks.audioTracks])
      for (const s of t.segments) {
        s.got = 0;
        s.bytes = undefined;
        s.attempts = 0;
        if (!s.persistent) {
          s.alotted = false;
          s.done = false;
          s.id = undefined;
        }
      }
  }

  /**
   * Forget the download's segments and delete its scratch directory. The workers close their files first, so
   * the directory can be removed.
   */
  async release() {
    const name = this.scratch;
    this.scratch = undefined;
    this.byId.clear();
    this.resetSegments();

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
    const pieces = Math.max(1, Math.ceil(video.length / CHUNK_SEGMENTS));
    for (let i = 0, k = 0; i < video.length; k++) {
      this.checkAborted();
      this.setPhase("mux", Math.min(1, k / pieces));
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
      this.checkAborted();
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
        for (let o = 0; o < size; o += WRITE_CHUNK, this.checkAborted())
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
        this.checkAborted();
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
    this.computeProgress();   // the final counts (progress is only computed a few times per second)
    this.setPhase("mux");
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
    this.checkAborted();

    // Browser downloading; resolves when the file is on disk
    const file = await outHandle.getFile();
    this.progress.size = file.size;
    this.progress.sizeExact = true;
    this.progress.percent = 1;
    this.progress.eta = 0;
    this.setPhase("save");
    const blobURL = URL.createObjectURL(file);
    try {
      this.downloadId = await hooks.host.saveBlob(blobURL, this.fileName);
    } finally {
      URL.revokeObjectURL(blobURL);
    }
    await this.saveSubtitles();
    this.progress.phase = "";
    this.emit("progress", this.publicProgress());
  }

  /** Report a step of the save (remux, hand-over to the browser). */
  private setPhase(phase: string, muxPercent = NaN) {
    this.progress.phase = phase;
    this.progress.muxPercent = muxPercent;
    this.progress.speed = this.progress.avgSpeed = 0;
    this.progress.eta = NaN;
    this.emit("progress", this.publicProgress());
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

  /** Progress after worker news; sent a few times per second (one message per chunk is far too many). */
  updateProgress(force = false) {
    if (this.paused && !force)
      return;
    const now = Date.now();
    if (!force && now - this.lastProgressEmit < PROGRESS_UPDATE_INTERVAL)
      return;
    this.lastProgressEmit = now;
    this.computeProgress();
    this.emit("progress", this.publicProgress());
  }

  /**
   * Sizes, percentages, speed and time left from the segments of the chosen tracks. A stream's size is not known
   * in advance: each track's is estimated from the bytes per second of media (per segment when there are no
   * durations) of its segments done so far, before that from the bandwidth the playlist announces.
   */
  computeProgress() {
    const p = this.progress;
    if (this.finished)
      return;
    let doneBytes = 0, doneSegments = 0, totalSegments = 0, size = 0, sizeKnown = true;
    let doneSeconds = NaN, totalSeconds = NaN;
    const status: string[] = [];
    for (const track of [this.videoTrack, this.audioTrack]) {
      if (!track || track.segments.length === 0)
        continue;
      // weights: media seconds when the playlist has durations (init segments have none: weight 0), else 1 per segment
      const timed = track.segments.some(s => s.duration !== undefined);
      let wDone = 0, wAll = 0, bDone = 0, got = 0;
      for (const s of track.segments) {
        const w = timed ? (s.duration ?? 0) : 1;
        const complete = !!s.done || s.inline !== undefined;
        wAll += w;
        if (complete) {
          wDone += w;
          bDone += s.bytes ?? s.got ?? 0;
          doneSegments++;
        }
        got += s.got ?? 0;
        totalSegments++;
        status.push(complete ? "complete" : s.alotted ? "processing" : "");
      }
      doneBytes += got;
      if (track === this.videoTrack && timed) {
        doneSeconds = wDone;
        totalSeconds = wAll;
      }
      let estimate = NaN;
      if (wDone > 0 && bDone > 0)
        estimate = bDone / wDone * wAll;
      else if (track.bandwidth && timed && wAll > 0)
        estimate = track.bandwidth / 8 * wAll;
      if (isNaN(estimate)) {
        if (track === this.videoTrack)
          sizeKnown = false;
        estimate = 0;   // audio: counted once its first segment is in (a variant's bandwidth includes its audio)
      }
      size += Math.max(estimate, got);
    }
    const exact = this.progressMode == ProgressMode.BYTES && p.totalBytes > 0;
    if (exact)
      size = p.totalBytes;
    p.doneBytes = doneBytes;
    p.doneSegments = doneSegments;
    p.totalSegments = totalSegments;
    p.doneSeconds = doneSeconds;
    p.totalSeconds = totalSeconds;
    p.segmentsStatus = status;
    p.size = exact || sizeKnown ? size : NaN;
    p.sizeExact = exact;
    const open = this.isOpen();
    if (open)
      p.percent = NaN;   // a live recording has no end to measure against
    else if (p.size > 0)
      p.percent = Math.min(doneBytes / p.size, doneSegments === totalSegments ? 1 : 0.999);
    else
      p.percent = totalSegments > 0 ? doneSegments / totalSegments : 0;

    // speed over the last few seconds; time left at that speed
    const now = Date.now();
    if (!this.paused && p.phase === "download") {
      this.samples.push([now, doneBytes]);
      while (this.samples.length > 2 && now - this.samples[1][0] >= SPEED_WINDOW)
        this.samples.shift();
      const [t0, b0] = this.samples[0];
      if (now - t0 >= 400)
        p.speed = Math.max(0, (doneBytes - b0) / ((now - t0) / 1000));
      p.timeElapsed += (now - (p.startTime || now)) / 1000;
      p.startTime = now;
    }
    p.avgSpeed = p.speed;
    p.eta = !open && p.speed > 0 && p.size > 0 ? Math.max(0, (p.size - doneBytes) / p.speed) : NaN;
  }

  /** The progress as sent to the popup (without the per-segment list). */
  publicProgress() {
    const { segmentsStatus, ...rest } = this.progress;
    return rest;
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

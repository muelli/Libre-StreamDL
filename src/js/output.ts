/**
 * Copyright (C) 2026 Tobias Mueller
 *
 * This file is part of StreamDL.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * StreamDL is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * StreamDL is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
 */

// Output choices besides MP4: Matroska (MKV) and audio only. Always a remux, never a re-encode.
// The chunked remux makes one file for each piece. A PieceSink joins the pieces into the output file.
// MP4 pieces are joined in Loader.appendFragments. This file joins Matroska and MP3 pieces.

import { ALL_FORMATS, Input, MkvOutputFormat, Mp3OutputFormat, type OutputFormat } from "mediabunny";
import { Log, LogType } from "./common";
import { concatSource } from "./loaders/Scratch";
import { iso639, type TextTrack } from "./loaders/mp4text";
import type { Loader } from "./loaders/Loader";

export type Container = "mp4" | "mkv";
/** `separate`: separate video and audio tracks go into two files (video only, audio only), not one. */
export interface OutputChoice { container: Container, audioOnly: boolean, separate: boolean }
/** What one output file of a save holds: all tracks, the video without audio, or the audio only. */
export type OutputPart = "all" | "video" | "audio";

/** What the popup shows for an item. */
export interface OutputInfo {
  format: Container;
  audioOnly: boolean;
  /** The container choice applies (streams). Plain files keep their format. */
  formats: boolean;
  /** Audio only applies (streams and video files). */
  audioOnlyOffered: boolean;
  /** The selected audio is a separate track, so audio only does not fetch the video, and "keep separate" applies. */
  audioSeparate: boolean;
  /** The choice "keep separate" (two files). It applies only with a separate audio track and without audio only. */
  separate: boolean;
  /** Codecs of the selected tracks that MP4 players mostly cannot play (VP8, Vorbis). Empty for others. */
  mkvCodecs: string[];
  /** The container is MKV because of `mkvCodecs`: the user did not choose one. */
  mkvAuto: boolean;
}

/** Plain files with a picture. Audio only remuxes them. Other plain files are saved as they are. */
const VIDEO_EXTS = new Set(["mp4", "m4v", "mov", "webm", "mkv", "ogv"]);

const extOf = (name: string) => name.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]?.toLowerCase() ?? "";

/** The name with a different extension. */
export function withExt(name: string, ext: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,5}$/, "") + "." + ext;
}

/** Audio-only extension: AAC in MP4 (.m4a), MP3 as is, all other codecs in Matroska audio (.mka). */
export function audioExt(codec: string | undefined): string {
  return codec === "mp3" ? "mp3" : codec === "aac" || !codec ? "m4a" : "mka";
}

/** WebM codecs that MP4 players mostly cannot play. VP9, AV1 and Opus play in MP4. */
const MKV_CODEC = /^(vp0?8\b|vorbis)/i;

const isStream = (l: Loader) => l.remux;

/** The selected tracks that need MKV for most players: names such as "VP8" and "Vorbis". */
function mkvCodecs(l: Loader): string[] {
  if (l.output.audioOnly)
    return [];
  const names = [l.videoTrack, l.audioTrack].flatMap(t => t?.codecs ? [t.codecs.split(".")[0]] : []);
  return names.filter(c => MKV_CODEC.test(c)).map(c => /^vp/i.test(c) ? "VP8" : "Vorbis");
}

/** The container of the output. A choice of the user stands. Else MKV when MP4 players could not play the codecs. */
export function containerOf(l: Loader): Container {
  return l.output.container === "mp4" && !l.outputChosen && mkvCodecs(l).length > 0 ? "mkv" : l.output.container;
}
const isVideoFile = (l: Loader) => !l.remux && VIDEO_EXTS.has(l.nativeExt ?? "");

/** The audio track that audio only saves: the selected separate audio, else the audio in the video. */
function audioSource(l: Loader) {
  const a = l.audioTrack;
  return a && a.segments.length > 0 ? a : undefined;
}

/** Codec guess before the download, from URLs and names. The save reads the real codec. */
function guessAudioCodec(l: Loader): string {
  const t = audioSource(l) ?? l.videoTrack;
  const s = [t?.name ?? "", ...(t?.segments.slice(0, 3).map(x => x.url) ?? []), l.nativeExt ?? ""].join(" ").toLowerCase();
  if (/\.mp3\b|mp4a\.40\.34|\bmp3\b/.test(s))
    return "mp3";
  return /opus|vorbis|flac|ac-?3|ec-?3|\.webm|\.weba|\.ogg|\.ogv|\.mkv|\bwebm\b|\bogv\b|\bmkv\b/.test(s) ? "other" : "aac";
}

/** The save makes two files: one with the video only, one with the audio only. */
export function splitAv(l: Loader): boolean {
  return l.output.separate && !l.output.audioOnly && !!audioSource(l);
}

/** Name of one file of a split save: <name>.video.<ext> or <name>.audio.<ext>. */
export function partName(name: string, part: OutputPart, ext: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,5}$/, "") + (part === "all" ? "" : "." + part) + "." + ext;
}

/** The names of the files that the save makes, as far as known before the download. */
export function outputNames(l: Loader): string[] {
  if (!splitAv(l))
    return [l.fileName];
  return [partName(l.fileName, "video", containerOf(l)), partName(l.fileName, "audio", audioExt(guessAudioCodec(l)))];
}

/** The extension that the output gets, as far as known before the download. */
function expectedExt(l: Loader): string {
  if (l.output.audioOnly && (isStream(l) || isVideoFile(l)))
    return audioExt(guessAudioCodec(l));
  if (isStream(l))
    return containerOf(l);
  return l.nativeExt || extOf(l.fileName) || "mp4";
}

/** After the playlist or file is read: the default container from the settings, and the extension. */
export function initOutput(l: Loader, defaultContainer: unknown, defaultAv?: unknown) {
  l.nativeExt ??= extOf(l.fileName);
  if (!l.outputChosen)
    l.output.container = defaultContainer === "mkv" ? "mkv" : "mp4";
  if (!l.separateChosen)
    l.output.separate = defaultAv === "separate";
  l.fileName = withExt(l.fileName, expectedExt(l));
}

/** Sets the container, audio only and "keep separate" of an item (popup, API). Undefined values stay. */
export function setOutput(l: Loader, container?: unknown, audioOnly?: unknown, separate?: unknown) {
  if (container === "mp4" || container === "mkv") {
    l.output.container = container;
    l.outputChosen = true;
  }
  if (audioOnly !== undefined && audioOnly !== null)
    l.output.audioOnly = (audioOnly === true || audioOnly === "true") && (isStream(l) || isVideoFile(l));
  if (separate !== undefined && separate !== null) {
    l.output.separate = separate === true || separate === "true";
    l.separateChosen = true;
  }
  if (l.fetched)
    l.fileName = withExt(l.fileName, expectedExt(l));
}

export function outputInfo(l: Loader): OutputInfo {
  return {
    format: containerOf(l), audioOnly: l.output.audioOnly, formats: isStream(l),
    audioOnlyOffered: isStream(l) || isVideoFile(l), audioSeparate: !!audioSource(l), separate: l.output.separate,
    mkvCodecs: [...new Set(mkvCodecs(l))], mkvAuto: containerOf(l) !== l.output.container
  };
}

/** The codec of the first audio track in the first parts of the input. Undefined when there is no audio. */
async function probeAudioCodec(parts: Blob[]): Promise<string | undefined> {
  const input = new Input({ formats: ALL_FORMATS, source: concatSource(parts.slice(0, 3)) });
  try {
    return (await input.getPrimaryAudioTrack())?.codec ?? undefined;
  } finally {
    input.dispose();
  }
}

/** Joins the files of the chunked remux into the output. */
export interface PieceSink {
  /** The format of each piece. */
  format(): OutputFormat;
  append(piece: Blob, first: boolean): Promise<void>;
  /** Writes the end of the file and closes it. `duration` in seconds. */
  finish(duration: number): Promise<void>;
  /** The subtitle went into the file. */
  embedded: boolean;
}

/**
 * The format and sink of a remux. No sink: the MP4 path of the loader (also .m4a).
 * `parts`: the input that the remux reads (for audio only, the codec decides the format).
 * `part` "audio": the audio-only output. Other parts use the container.
 */
export async function planOutput(l: Loader, parts: Blob[], writable: FileSystemWritableFileStream,
  text: () => TextTrack | undefined, part: OutputPart): Promise<{ ext: string, sink?: PieceSink }> {
  if (part !== "audio")
    return containerOf(l) === "mkv" ? { ext: "mkv", sink: new MkvJoiner(writable, text) } : { ext: "mp4" };
  const codec = await probeAudioCodec(parts);
  if (!codec)
    throw new Error("the stream has no audio track");
  const ext = audioExt(codec);
  Log(LogType.TRACE, "#output", `audio only: ${codec} -> .${ext}`);
  return { ext, sink: ext === "m4a" ? undefined : ext === "mp3" ? new Mp3Joiner(writable) : new MkvJoiner(writable, () => undefined) };
}

/** Copies a Blob to the writable in chunks. */
async function copyBlob(blob: Blob, writable: FileSystemWritableFileStream) {
  const CHUNK = 4 << 20;
  for (let o = 0; o < blob.size; o += CHUNK)
    await writable.write(new Uint8Array(await blob.slice(o, Math.min(o + CHUNK, blob.size)).arrayBuffer()));
}

/** Byte length of the MPEG audio Layer III frame with header `h`. 0 if `h` is no such header. */
function mp3FrameLength(h: Uint8Array): number {
  if (h.length < 4 || h[0] !== 0xff || (h[1] & 0xe0) !== 0xe0 || ((h[1] >> 1) & 3) !== 1)
    return 0;
  const version = (h[1] >> 3) & 3;   // 3: MPEG-1, 2: MPEG-2, 0: MPEG-2.5
  const kbps = (version === 3 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160])[h[2] >> 4] ?? 0;
  const rate = [44100, 48000, 32000][(h[2] >> 2) & 3] / (version === 3 ? 1 : version === 2 ? 2 : 4);
  return kbps && rate ? Math.floor((version === 3 ? 144000 : 72000) * kbps / rate) + ((h[2] >> 1) & 1) : 0;
}

/**
 * MP3 pieces are MP3 frames, so the join is a concatenation. Each piece starts with a Xing frame:
 * mediabunny 1.66.3 writes no packets when it is off. Its counts are for one piece only, so the join removes it, and an ID3 tag.
 */
class Mp3Joiner implements PieceSink {
  embedded = false;
  constructor(private writable: FileSystemWritableFileStream) { }
  format() { return new Mp3OutputFormat(); }
  async append(piece: Blob) {
    const h = new Uint8Array(await piece.slice(0, 10).arrayBuffer());
    let at = h.length === 10 && h[0] === 0x49 && h[1] === 0x44 && h[2] === 0x33
      ? 10 + ((h[6] << 21) | (h[7] << 14) | (h[8] << 7) | h[9]) + (h[5] & 0x10 ? 10 : 0) : 0;
    const first = new Uint8Array(await piece.slice(at, at + 2048).arrayBuffer());
    const len = mp3FrameLength(first);
    const tag = new TextDecoder("latin1").decode(first.subarray(0, len));
    if (len && /Xing|Info/.test(tag))
      at += len;
    await copyBlob(piece.slice(at), this.writable);
  }
  async finish() { await this.writable.close(); }
}

// ---- Matroska ----------------------------------------------------------------------------------------------------

const ID = {
  EBML: 0x1A45DFA3, Segment: 0x18538067, SeekHead: 0x114D9B74, Seek: 0x4DBB, SeekID: 0x53AB, SeekPosition: 0x53AC,
  Info: 0x1549A966, TimestampScale: 0x2AD7B1, Duration: 0x4489, MuxingApp: 0x4D80, WritingApp: 0x5741,
  Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackUID: 0x73C5, TrackType: 0x83, FlagLacing: 0x9C,
  FlagDefault: 0x88, CodecID: 0x86, Language: 0x22B59C, Name: 0x536E,
  Cluster: 0x1F43B675, Timestamp: 0xE7, BlockGroup: 0xA0, Block: 0xA1, BlockDuration: 0x9B,
  Cues: 0x1C53BB6B, CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7, CueTrack: 0xF7, CueClusterPosition: 0xF1
};
const APP = "Libre StreamDL";
const enc = new TextEncoder();

type Bytes = Uint8Array<ArrayBuffer>;

function cat(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Big-endian unsigned integer in `width` bytes (at most 8). */
function be(v: number, width: number): Bytes {
  const out = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--, v = Math.floor(v / 256))
    out[i] = v % 256;
  return out;
}

function idBytes(id: number): Bytes {
  return be(id, id >= 0x1000000 ? 4 : id >= 0x10000 ? 3 : id >= 0x100 ? 2 : 1);
}

/** EBML size: the shortest form, or `width` bytes. */
function sizeBytes(n: number, width?: number): Bytes {
  let w = width ?? 1;
  while (!width && n >= 2 ** (7 * w) - 1)
    w++;
  const b = be(n, w);
  b[0] |= 0x80 >> (w - 1);
  return b;
}

function el(id: number, ...data: Uint8Array[]): Bytes {
  const body = cat(data);
  return cat([idBytes(id), sizeBytes(body.length), body]);
}

function uint(id: number, v: number, width?: number): Bytes {
  let w = width ?? 1;
  while (!width && w < 8 && v >= 2 ** (8 * w))
    w++;
  return el(id, be(v, w));
}

function float64(id: number, v: number): Bytes {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return el(id, b);
}

const str = (id: number, s: string) => el(id, enc.encode(s));

/** Reads an EBML variable-size integer. `marker`: keep the length bits (element IDs). -1: unknown size. */
function vint(b: Uint8Array, at: number, marker: boolean): { value: number, len: number } {
  const first = b[at];
  let len = 1;
  while (len <= 8 && !(first & (0x80 >> (len - 1))))
    len++;
  let v = marker ? first : first & (0xff >> len);
  let ones = v === (0xff >> len);
  for (let i = 1; i < len; i++) {
    v = v * 256 + b[at + i];
    ones &&= b[at + i] === 0xff;
  }
  return { value: !marker && ones ? -1 : v, len };
}

/** Header of the element at `pos`: ID, data size (-1: unknown) and the position of its data. */
async function header(file: Blob, pos: number): Promise<{ id: number, size: number, data: number }> {
  const b = new Uint8Array(await file.slice(pos, pos + 12).arrayBuffer());
  const id = vint(b, 0, true);
  const size = vint(b, id.len, false);
  return { id: id.value, size: size.value, data: pos + id.len + size.len };
}

/** The child elements of an element body: [id, bytes of the whole child]. */
function children(body: Uint8Array): [number, Uint8Array][] {
  const out: [number, Uint8Array][] = [];
  for (let p = 0; p < body.length;) {
    const id = vint(body, p, true);
    const size = vint(body, p + id.len, false);
    const end = p + id.len + size.len + size.value;
    out.push([id.value, body.subarray(p, end)]);
    p = end;
  }
  return out;
}

/**
 * Joins Matroska pieces (mediabunny MkvOutputFormat, one for each piece) into one Matroska file.
 * The pieces have one timeline (the remux trims them), so their clusters are copied as they are.
 * Our header: the EBML header and the tracks of the first piece, a new Info (duration) and SeekHead.
 * At the end: Cues with one entry for each cluster, so players can seek.
 * A subtitle becomes a text track (S_TEXT/UTF8). Each cue is a cluster between the media clusters, in time order.
 */
export class MkvJoiner implements PieceSink {
  embedded = false;
  private pos = 0;
  private segmentData = 0;
  private durationAt = 0;
  private seekHeadAt = 0;
  private infoRel = 0;
  private tracksRel = 0;
  private headDone = false;
  private cuePoints: Uint8Array[] = [];
  private cues: { start: number, end: number, text: string }[] = [];
  private nextCue = 0;
  private subTrack = 0;
  private lastCluster = -1;

  constructor(private writable: FileSystemWritableFileStream, private text: () => TextTrack | undefined) { }

  format() { return new MkvOutputFormat(); }

  private async write(data: Uint8Array) {
    await this.writable.write(data as Bytes);
    this.pos += data.length;
  }

  private seekHead(cuesRel: number): Bytes {
    const seek = (id: number, rel: number) => el(ID.Seek, el(ID.SeekID, idBytes(id)), uint(ID.SeekPosition, rel, 8));
    return el(ID.SeekHead, seek(ID.Info, this.infoRel), seek(ID.Tracks, this.tracksRel), seek(ID.Cues, cuesRel));
  }

  /** Writes the EBML header, the Segment start, SeekHead, Info and Tracks (with the subtitle track). */
  private async writeHead(ebml: Uint8Array, tracks: Uint8Array) {
    let entries = children(tracks).filter(([id]) => id === ID.TrackEntry).map(([, b]) => b);
    try {
      const t = this.text();
      if (t) {
        this.subTrack = entries.length + 1;
        entries = [...entries, el(ID.TrackEntry, uint(ID.TrackNumber, this.subTrack), uint(ID.TrackUID, 0x5D1000 + this.subTrack),
          uint(ID.TrackType, 0x11), uint(ID.FlagLacing, 0), uint(ID.FlagDefault, 0), str(ID.CodecID, "S_TEXT/UTF8"),
          str(ID.Language, iso639(t.lang)), str(ID.Name, t.name))];
        this.cues = t.cues;
        this.embedded = true;
      }
    } catch (e: any) {
      Log(LogType.WARN, "#mkv", "subtitle not embedded: " + (e?.message ?? e));
    }
    await this.write(ebml);
    // Segment size: 8 bytes, written at the end.
    await this.write(cat([idBytes(ID.Segment), sizeBytes(0, 8)]));
    this.segmentData = this.pos;
    const info = el(ID.Info, uint(ID.TimestampScale, 1e6), str(ID.MuxingApp, APP), str(ID.WritingApp, APP), float64(ID.Duration, 0));
    this.infoRel = this.seekHead(0).length;
    this.tracksRel = this.infoRel + info.length;
    this.seekHeadAt = this.pos;
    await this.write(this.seekHead(0));
    this.durationAt = this.pos + info.length - 8;
    await this.write(info);
    await this.write(el(ID.Tracks, ...entries));
    this.headDone = true;
  }

  /** Writes the subtitle cues that start before `ms` (Infinity: all), each as its own cluster. */
  private async flushCues(ms: number) {
    for (; this.nextCue < this.cues.length; this.nextCue++) {
      const c = this.cues[this.nextCue];
      const start = Math.round(c.start * 1000);
      if (start >= ms)
        break;
      const block = el(ID.Block, new Uint8Array([0x80 | this.subTrack, 0, 0, 0]), enc.encode(c.text));
      await this.write(el(ID.Cluster, uint(ID.Timestamp, start), el(ID.BlockGroup, block,
        uint(ID.BlockDuration, Math.max(1, Math.round(c.end * 1000) - start)))));
    }
  }

  async append(piece: Blob, first: boolean) {
    const ebml = await header(piece, 0);
    const segment = await header(piece, ebml.data + ebml.size);
    const end = segment.size < 0 ? piece.size : segment.data + segment.size;
    let tracks: Uint8Array | undefined;
    for (let p = segment.data; p < end;) {
      const h = await header(piece, p);
      const next = h.size < 0 ? end : h.data + h.size;
      if (first && h.id === ID.Tracks)
        tracks = new Uint8Array(await piece.slice(h.data, next).arrayBuffer());
      else if (h.id === ID.Cluster) {
        if (!this.headDone)
          await this.writeHead(new Uint8Array(await piece.slice(0, ebml.data + ebml.size).arrayBuffer()), tracks ?? new Uint8Array());
        const t = await header(piece, h.data);
        const ms = t.id === ID.Timestamp ? be2num(new Uint8Array(await piece.slice(t.data, t.data + t.size).arrayBuffer())) : 0;
        await this.flushCues(ms);
        // One cue point for each cluster with a new time, on the first track (video, or the audio of audio only).
        if (ms > this.lastCluster)
          this.cuePoints.push(el(ID.CuePoint, uint(ID.CueTime, ms),
            el(ID.CueTrackPositions, uint(ID.CueTrack, 1), uint(ID.CueClusterPosition, this.pos - this.segmentData))));
        this.lastCluster = Math.max(this.lastCluster, ms);
        await copyBlob(piece.slice(p, next), this.writable);
        this.pos += next - p;
      }
      p = next;
    }
    if (first && !this.headDone)
      throw new Error("mkv: the first piece has no clusters");
  }

  async finish(duration: number) {
    await this.flushCues(Infinity);
    const cuesRel = this.pos - this.segmentData;
    await this.write(el(ID.Cues, ...this.cuePoints));
    const d = new Uint8Array(8);
    new DataView(d.buffer).setFloat64(0, Math.max(0, duration) * 1000);
    await this.writable.write({ type: "write", position: this.durationAt, data: d });
    await this.writable.write({ type: "write", position: this.seekHeadAt, data: this.seekHead(cuesRel) });
    await this.writable.write({ type: "write", position: this.segmentData - 8, data: sizeBytes(this.pos - this.segmentData, 8) });
    await this.writable.close();
  }
}

function be2num(b: Uint8Array): number {
  let v = 0;
  for (const x of b)
    v = v * 256 + x;
  return v;
}

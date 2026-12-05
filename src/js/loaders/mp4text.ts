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

// Subtitles as an MP4 text track (3GPP timed text, "tx3g").
// mediabunny 1.55.7 writes subtitles only as WebVTT in MP4 ("wvtt"). ffmpeg, mpv and many players cannot read that.
// tx3g plays in VLC, mpv, ffmpeg-based players and QuickTime. So we add the track to the finished MP4 ourselves.

export interface Cue { start: number, end: number, text: string }

/** One tx3g sample: a time span and its text ("" for a gap). Times in milliseconds. */
interface Sample { duration: number, data: Uint8Array }

type Bytes = Uint8Array<ArrayBuffer>;

const TIMESCALE = 1000;
const enc = new TextEncoder();

/** The cues of a WebVTT file. Tags go away, because tx3g has no inline markup. */
export function parseVttCues(vtt: string): Cue[] {
  const time = (s: string) => {
    const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})/.exec(s.trim());
    return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000 : NaN;
  };
  const cues: Cue[] = [];
  for (const block of vtt.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = block.split("\n");
    const at = lines.findIndex(l => l.includes("-->"));
    if (at < 0)
      continue;
    const [a, b] = lines[at].split("-->");
    const start = time(a), end = time(b);
    if (!(end > start))
      continue;
    const text = lines.slice(at + 1).join("\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
      .replace(/&lrm;|&rlm;/g, "").replace(/&amp;/g, "&")
      .trim();
    if (text)
      cues.push({ start: Math.max(0, start), end, text });
  }
  return cues;
}

/** tx3g samples from cues. Cues can overlap, so the timeline is cut at each cue boundary. */
function samplesOf(cues: Cue[]): Sample[] {
  const ms = (t: number) => Math.round(t * TIMESCALE);
  const cuts = [...new Set([0, ...cues.flatMap(c => [ms(c.start), ms(c.end)])])].sort((x, y) => x - y);
  const out: Sample[] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const from = cuts[i], to = cuts[i + 1];
    let text = enc.encode(cues.filter(c => ms(c.start) <= from && ms(c.end) >= to).map(c => c.text).join("\n"));
    if (text.length > 0xffff)
      text = text.subarray(0, 0xffff);
    const data = new Uint8Array(2 + text.length);
    new DataView(data.buffer).setUint16(0, text.length);
    data.set(text, 2);
    out.push({ duration: to - from, data });
  }
  return out;
}

// ---- box writing ---------------------------------------------------------------------------------------------------

function cat(parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function u(bits: 8 | 16 | 32, ...values: number[]): Bytes {
  const out = new Uint8Array(values.length * bits / 8);
  const dv = new DataView(out.buffer);
  values.forEach((v, i) => bits === 8 ? dv.setUint8(i, v) : bits === 16 ? dv.setUint16(i * 2, v) : dv.setUint32(i * 4, v >>> 0));
  return out;
}

function u64(v: number): Bytes {
  return u(32, Math.floor(v / 2 ** 32), v >>> 0);
}

function box(type: string, ...parts: Uint8Array[]): Bytes {
  const body = cat(parts);
  return cat([u(32, body.length + 8), enc.encode(type), body]);
}

function fullBox(type: string, version: number, flags: number, ...parts: Uint8Array[]): Bytes {
  return box(type, u(32, (version << 24) | flags), ...parts);
}

/** ISO 639-2/T code of a language tag ("en", "de-DE", "eng"). "und" when it is not known. */
export function iso639(tag: string | undefined): string {
  const t = (tag ?? "").toLowerCase().split(/[-_]/)[0];
  const two: Record<string, string> = {
    en: "eng", de: "deu", fr: "fra", es: "spa", it: "ita", pt: "por", nl: "nld", ru: "rus", ja: "jpn", zh: "zho",
    ko: "kor", ar: "ara", pl: "pol", sv: "swe", da: "dan", no: "nor", nb: "nob", nn: "nno", fi: "fin", tr: "tur",
    cs: "ces", el: "ell", he: "heb", hi: "hin", hu: "hun", ro: "ron", uk: "ukr", sk: "slk", sl: "slv", hr: "hrv",
    sr: "srp", bg: "bul", ca: "cat", eu: "eus", gl: "glg", et: "est", lv: "lav", lt: "lit", id: "ind", ms: "msa",
    th: "tha", vi: "vie", fa: "fas", ur: "urd", bn: "ben", ta: "tam", te: "tel", ga: "gle", cy: "cym", is: "isl"
  };
  if (/^[a-z]{3}$/.test(t))
    return t;
  return two[t] ?? "und";
}

/** The sample description: default style (white, centred, bottom), as ffmpeg's mov_text encoder writes it. */
function tx3gEntry(): Bytes {
  const font = enc.encode("Serif");
  return box("tx3g",
    u(8, 0, 0, 0, 0, 0, 0), u(16, 1),            // SampleEntry: reserved, data_reference_index
    u(32, 0), u(8, 1, 0xff), u(32, 0),           // display flags, horizontal centre, vertical bottom, background
    u(16, 0, 0, 0, 0),                           // BoxRecord
    u(16, 0, 0, 1), u(8, 0, 18), u(32, 0xffffffff),   // StyleRecord: chars, font 1, plain, size 18, white
    box("ftab", u(16, 1, 1), u(8, font.length), font));
}

interface TrackOptions {
  trackId: number,
  lang: string,
  name: string,
  /** Movie timescale (mvhd), for the tkhd duration. */
  movieTimescale: number,
  samples: Sample[],
  /** Not fragmented: absolute file offset of the sample data. Fragmented: undefined (samples go in a moof). */
  chunkOffset?: number
}

function trak(o: TrackOptions): Bytes {
  const total = o.samples.reduce((t, s) => t + s.duration, 0);
  const lang = iso639(o.lang);
  const packed = [...lang].reduce((v, c) => (v << 5) | (c.charCodeAt(0) - 0x60), 0);
  const tables = o.chunkOffset === undefined ? [
    fullBox("stts", 0, 0, u(32, 0)), fullBox("stsc", 0, 0, u(32, 0)), fullBox("stsz", 0, 0, u(32, 0, 0)), fullBox("stco", 0, 0, u(32, 0))
  ] : [
    fullBox("stts", 0, 0, u(32, o.samples.length), ...o.samples.map(s => u(32, 1, s.duration))),
    fullBox("stsc", 0, 0, u(32, 1, 1, o.samples.length, 1)),
    fullBox("stsz", 0, 0, u(32, 0, o.samples.length), ...o.samples.map(s => u(32, s.data.length))),
    o.chunkOffset > 0xffffffff ? fullBox("co64", 0, 0, u(32, 1), u64(o.chunkOffset)) : fullBox("stco", 0, 0, u(32, 1, o.chunkOffset))
  ];
  const duration = o.chunkOffset === undefined ? 0 : Math.round(total * o.movieTimescale / TIMESCALE);
  return box("trak",
    fullBox("tkhd", 0, 3, u(32, 0, 0, o.trackId, 0, duration, 0, 0), u(16, 0, 0, 0, 0),
      u(32, 0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000), u(32, 0, 0)),
    box("mdia",
      fullBox("mdhd", 0, 0, u(32, 0, 0, TIMESCALE, o.chunkOffset === undefined ? 0 : total), u(16, packed, 0)),
      fullBox("hdlr", 0, 0, u(32, 0), enc.encode("sbtl"), u(32, 0, 0, 0), enc.encode(o.name.replace(/\0/g, "") + "\0")),
      box("minf",
        fullBox("nmhd", 0, 0),
        box("dinf", fullBox("dref", 0, 0, u(32, 1), fullBox("url ", 0, 1))),
        box("stbl", fullBox("stsd", 0, 0, u(32, 1), tx3gEntry()), ...tables))));
}

// ---- box reading ---------------------------------------------------------------------------------------------------

/** Child boxes of `buf[from, to)`: type, start and size. */
function children(buf: Uint8Array, from: number, to: number) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const out: { type: string, start: number, size: number }[] = [];
  for (let p = from; p + 8 <= to;) {
    let size = dv.getUint32(p);
    if (size === 1)
      size = Number(dv.getBigUint64(p + 8));
    else if (size === 0)
      size = to - p;
    if (size < 8 || p + size > to)
      throw new Error("mp4: bad box in moov");
    out.push({ type: String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]), start: p, size });
    p += size;
  }
  return out;
}

/**
 * Adds a text track to a moov box and returns the new moov.
 * The track id is mvhd next_track_ID. A moov with mvex (fragmented) also gets a trex for it.
 */
function withTrack(moov: Uint8Array, o: Omit<TrackOptions, "trackId" | "movieTimescale">): { moov: Bytes, trackId: number } {
  const kids = children(moov, 8, moov.length);
  const mvhd = kids.find(k => k.type === "mvhd");
  if (!mvhd)
    throw new Error("mp4: moov without mvhd");
  const header = moov.slice(mvhd.start, mvhd.start + mvhd.size);
  const dv = new DataView(header.buffer);
  const v1 = header[8] === 1;
  const timescale = dv.getUint32(v1 ? 28 : 20);
  const nextAt = v1 ? 116 : 104;
  const trackId = dv.getUint32(nextAt);
  dv.setUint32(nextAt, trackId + 1);
  const track = trak({ ...o, trackId, movieTimescale: timescale });
  const parts: Uint8Array[] = [];
  const lastTrak = kids.map(k => k.type).lastIndexOf("trak");
  kids.forEach((k, i) => {
    const bytes = moov.subarray(k.start, k.start + k.size);
    if (k.type === "mvhd")
      parts.push(header);
    else if (k.type === "mvex")
      parts.push(box("mvex", moov.subarray(k.start + 8, k.start + k.size), fullBox("trex", 0, 0, u(32, trackId, 1, 0, 0, 0))));
    else
      parts.push(bytes);
    if (i === lastTrak)
      parts.push(track);
  });
  return { moov: box("moov", ...parts), trackId };
}

/** moof + mdat with all samples of the text track, timed from 0. `seq` is the fragment sequence number. */
function fragment(seq: number, trackId: number, samples: Sample[]): Bytes {
  const entries = samples.map(s => u(32, s.duration, s.data.length));
  // trun data_offset is relative to the moof start (default-base-is-moof): the moof size plus the mdat header.
  const trunSize = 8 + 4 + 8 + samples.length * 8;
  const moofSize = 8 + 16 + (8 + 16 + 20 + trunSize);
  const moof = box("moof",
    fullBox("mfhd", 0, 0, u(32, seq)),
    box("traf",
      fullBox("tfhd", 0, 0x020000, u(32, trackId)),
      fullBox("tfdt", 1, 0, u64(0)),
      fullBox("trun", 0, 0x000301, u(32, samples.length, moofSize + 8), ...entries)));
  if (moof.length !== moofSize)
    throw new Error("mp4: moof size mismatch");
  return cat([moof, box("mdat", ...samples.map(s => s.data))]);
}

export interface TextTrack { cues: Cue[], lang: string, name: string }

/**
 * Fragmented MP4 (the chunked remux): the new moov of the first piece, and a fragment with all subtitle samples.
 * The fragment goes directly after the moov, so a player has the subtitles before the media.
 */
export function fragmentedTextTrack(moov: Uint8Array, t: TextTrack, seq: number): { moov: Bytes, fragment: Bytes } {
  const samples = samplesOf(t.cues);
  const r = withTrack(moov, { lang: t.lang, name: t.name, samples });
  return { moov: r.moov, fragment: fragment(seq, r.trackId, samples) };
}

/**
 * MP4 with the moov at the end: the bytes that replace the moov at `moovAt`.
 * They are an mdat with the subtitle samples and the new moov. The data before the moov does not move.
 */
export function trailingTextTrack(moov: Uint8Array, moovAt: number, t: TextTrack): Bytes {
  const samples = samplesOf(t.cues);
  const mdat = box("mdat", ...samples.map(s => s.data));
  const r = withTrack(moov, { lang: t.lang, name: t.name, samples, chunkOffset: moovAt + 8 });
  return cat([mdat, r.moov]);
}

/** Top-level boxes of a file: type, start and size. Reads only the box headers. */
export async function topBoxes(file: Blob): Promise<{ type: string, start: number, size: number }[]> {
  const out: { type: string, start: number, size: number }[] = [];
  for (let p = 0; p + 8 <= file.size;) {
    const dv = new DataView(await file.slice(p, p + 16).arrayBuffer());
    let size = dv.getUint32(0);
    if (size === 1)
      size = Number(dv.getBigUint64(8));
    else if (size === 0)
      size = file.size - p;
    if (size < 8)
      throw new Error("mp4: bad top-level box");
    out.push({ type: String.fromCharCode(dv.getUint8(4), dv.getUint8(5), dv.getUint8(6), dv.getUint8(7)), start: p, size });
    p += size;
  }
  return out;
}

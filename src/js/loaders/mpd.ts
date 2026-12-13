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
 *
 * @format
 */

import { LIVE_EDGE_SEGMENTS, Loader, Segment, Track, liveFromStart } from "./Loader";
import { Log, LogType, safeFetch } from "../common";
import { hooks } from "../engine/hooks";
import { mergeWebVtt, ttmlToVtt } from "./webvtt";
import { type WvttCue, initTimescale, wvttCues, wvttVtt } from "./wvtt";
import { isCues, parseCues, webmInit } from "./webm";

/**
 * MPEG-DASH (.mpd).
 * One item for each MPD. Video representations are the qualities (default: highest bandwidth).
 * Audio representations (separate AdaptationSets) are the audio tracks, plus a last "None".
 * Text representations are the subtitles: WebVTT files or segments, WebVTT in MP4 (wvtt), TTML files or segments,
 * TTML in MP4 (stpp). Other formats are listed with " [not supported]"; their start fails with a message.
 * Segment addressing: SegmentTemplate ($RepresentationID$, $Number$, $Time$, $Bandwidth$, %0Nd widths,
 * @duration or SegmentTimeline), SegmentList (media/mediaRange, Initialization sourceURL/range),
 * SegmentBase (indexRange: the sidx is fetched and split into byte-range segments), or a bare BaseURL (one file).
 * BaseURL resolves in this order: MPD, Period, AdaptationSet, Representation.
 * Periods are joined. Each track uses the matching representation of each Period (same id, else nearest size).
 * The first segment of each later Period starts a new remux piece (Segment.discontinuity).
 * Thus timestamps that restart in each Period continue.
 * Each media segment has its duration, so the chunked remux pairs video and audio segments by time.
 * Tracks with ContentProtection show it in their name and are not downloaded.
 * Live MPDs (type="dynamic") are recorded: the MPD is read again (minimumUpdatePeriod, 1-10 s) and new segments
 * are appended, until the MPD becomes static, the user stops, no segment comes for LIVE_IDLE_SECONDS,
 * or LIVE_MAX_SECONDS of media are recorded.
 */

const VIDEO_CODEC = /^(avc|hvc|hev|vp0?[89]|av01|mp4v|dvh|dvhe)/i;
const AUDIO_CODEC = /^(mp4a|ac-3|ec-3|opus|flac|vorbis|mp3|alac|dtsc|dtse)/i;
const TEXT_CODEC = /^(stpp|wvtt|tx3g)/i;
/** A live recording stops after this much media. The user can stop it earlier. */
const LIVE_MAX_SECONDS = 4 * 3600;
/** A live recording ends when the MPD gives no new segment for this time. */
const LIVE_IDLE_SECONDS = 60;
/** SegmentTemplate@duration live: the recording starts at most this far behind the live edge. */
const LIVE_BACK_SECONDS = 30;

type Kind = "video" | "audio" | "text" | "other";
/** Subtitle formats. "" (unknown) is not supported. */
type TextFormat = "vtt" | "ttml" | "stpp" | "wvtt" | "";

interface Rep {
  kind: Kind,
  id: string,
  bandwidth: number,
  width: number,
  height: number,
  codecs: string,
  mime: string,
  lang: string,
  label: string,
  main: boolean,
  /** Index of its AdaptationSet in the period. */
  asIndex: number,
  isProtected: boolean,
  /** A video representation with audio in its codecs (sound in the video segments). */
  muxedAudio: boolean,
  /** presentationTimeOffset in seconds. Cue times in stpp and wvtt samples are media times, so they include it. */
  pto: number,
  segments: Segment[]
}

interface Period {
  start: number,
  duration: number,
  reps: Rep[]
}

interface TrackInfo {
  name: string,
  rep: Rep,
  segments: Segment[],
  isProtected: boolean
}

/** Wall clock data of a live MPD, for the segments that are available now. */
interface LiveClock {
  /** Seconds since the Unix epoch: now, and MPD@availabilityStartTime. */
  now: number,
  ast: number,
  /** MPD@timeShiftBufferDepth in seconds, if any. */
  depth?: number
}

function kids(el: Element | null | undefined, name: string): Element[] {
  if (!el)
    return [];
  return Array.from(el.children).filter(c => c.localName === name);
}

function kid(el: Element | null | undefined, name: string): Element | undefined {
  return kids(el, name)[0];
}

/** First value of an attribute along `els` (most specific first). */
function inherit(els: (Element | undefined)[], name: string): string | undefined {
  for (const e of els)
    if (e && e.hasAttribute(name))
      return e.getAttribute(name)!;
  return undefined;
}

/** ISO 8601 duration (PnYnMnDTnHnMnS) in seconds. A year is 365 days and a month is 30 days. */
export function isoDuration(s: string | null | undefined): number | undefined {
  if (!s)
    return undefined;
  const m = /^(-)?P(?:([\d.]+)Y)?(?:([\d.]+)M)?(?:([\d.]+)W)?(?:([\d.]+)D)?(?:T(?:([\d.]+)H)?(?:([\d.]+)M)?(?:([\d.]+)S)?)?$/.exec(s.trim());
  if (!m)
    return undefined;
  const n = (i: number) => Number(m[i] ?? 0);
  const v = n(2) * 31536000 + n(3) * 2592000 + n(4) * 604800 + n(5) * 86400 + n(6) * 3600 + n(7) * 60 + n(8);
  return m[1] ? -v : v;
}

/** Fills a SegmentTemplate URL: $RepresentationID$, $Number$, $Time$, $Bandwidth$ (with optional %0Nd), $$. */
export function fillTemplate(t: string, v: { RepresentationID: string, Number?: number, Time?: number, Bandwidth: number }): string {
  return t.replace(/\$(RepresentationID|Number|Time|Bandwidth|SubNumber)?(?:%0?(\d*)[dxX])?\$/g, (_m, name: string | undefined, width: string | undefined) => {
    if (!name)
      return "$";
    const value = String((v as any)[name] ?? "");
    return width ? value.padStart(Number(width), "0") : value;
  });
}

function range(s: string | null | undefined): { start: number, end: number } | undefined {
  const m = s ? /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(s) : null;
  return m ? { start: Number(m[1]), end: Number(m[2]) } : undefined;
}

/** Media subsegments listed by a sidx box (bytes `buf`, which starts at file offset `at`). */
export function parseSidx(buf: Uint8Array, at: number): { range: { start: number, end: number }, duration: number }[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = 0;
  // Skip data before the sidx. An indexRange can start a little early.
  while (p + 8 <= buf.length) {
    const size = dv.getUint32(p);
    const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
    if (type === "sidx")
      break;
    if (size < 8)
      throw new Error("sidx: bad box");
    p += size;
  }
  if (p + 8 > buf.length)
    throw new Error("sidx: not found in the index range");
  const boxSize = dv.getUint32(p);
  const version = buf[p + 8];
  let q = p + 12 + 4;   // header, version/flags, reference_ID
  const timescale = dv.getUint32(q); q += 4;
  let firstOffset: number;
  if (version === 0) {
    q += 4;   // earliest_presentation_time
    firstOffset = dv.getUint32(q); q += 4;
  } else {
    q += 8;
    firstOffset = Number(dv.getBigUint64(q)); q += 8;
  }
  q += 2;   // reserved
  const count = dv.getUint16(q); q += 2;
  let offset = at + p + boxSize + firstOffset;
  const out: { range: { start: number, end: number }, duration: number }[] = [];
  for (let i = 0; i < count; i++, q += 12) {
    const ref = dv.getUint32(q);
    if (ref & 0x80000000)
      throw new Error("sidx: hierarchical index (reference to another sidx) is not supported");
    const size = ref & 0x7fffffff;
    out.push({ range: { start: offset, end: offset + size - 1 }, duration: dv.getUint32(q + 4) / timescale });
    offset += size;
  }
  return out;
}

/** The TTML documents in the mdat boxes of an MP4 segment (DASH stpp). */
export function stppDocuments(buf: Uint8Array): string[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const docs: string[] = [];
  for (let p = 0; p + 8 <= buf.length;) {
    let size = dv.getUint32(p);
    let head = 8;
    if (size === 1) {
      size = Number(dv.getBigUint64(p + 8));
      head = 16;
    } else if (size === 0)
      size = buf.length - p;
    if (size < head)
      break;
    if (String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]) === "mdat") {
      const text = new TextDecoder().decode(buf.subarray(p + head, Math.min(p + size, buf.length)));
      // One mdat can hold several samples, each a full document.
      docs.push(...text.split(/(?<=<\/(?:[\w-]+:)?tt>)/).filter(d => /<(?:[\w-]+:)?tt[\s>]/.test(d)));
    }
    p += size;
  }
  return docs;
}

function kindOf(as: Element, rep: Element): Kind {
  const ct = as.getAttribute("contentType");
  if (ct === "video" || ct === "audio" || ct === "text")
    return ct;
  if (ct)
    return "other";
  const mime = inherit([rep, as], "mimeType") ?? "";
  const codecs = (inherit([rep, as], "codecs") ?? "").split(",").map(c => c.trim()).filter(Boolean);
  if (codecs.some(c => TEXT_CODEC.test(c)) || /^text\//.test(mime) || /ttml|vtt/.test(mime))
    return "text";
  if (mime.startsWith("image/"))
    return "other";
  if (mime.startsWith("video/") || codecs.some(c => VIDEO_CODEC.test(c)))
    return "video";
  if (mime.startsWith("audio/") || codecs.some(c => AUDIO_CODEC.test(c)))
    return "audio";
  return "other";
}

/** The subtitle format of a text representation, from mimeType, codecs and the file name. */
function textFormat(rep: Rep): TextFormat {
  const codecs = rep.codecs.toLowerCase();
  const url = rep.segments.find(s => s.duration !== undefined)?.url.split(/[?#]/)[0].toLowerCase() ?? "";
  if (rep.mime === "application/mp4" || /\.(m4s|mp4|m4t|cmft)$/.test(url))
    return codecs.startsWith("stpp") ? "stpp" : codecs.startsWith("wvtt") ? "wvtt" : "";
  if (rep.mime === "text/vtt" || codecs === "wvtt" || /\.vtt$/.test(url))
    return "vtt";
  if (/ttml/.test(rep.mime) || codecs.startsWith("stpp") || /\.(ttml|dfxp|xml)$/.test(url))
    return "ttml";
  return "";
}

/** The representation of `cands` that continues `like` in another Period: same id, else nearest language and size. */
function pick(cands: Rep[], like: Rep): Rep | undefined {
  return cands.find(r => r.id !== "" && r.id === like.id) ??
    [...cands].sort((x, y) =>
      (like.lang && (x.lang === like.lang) !== (y.lang === like.lang) ? (x.lang === like.lang ? -1 : 1) : 0) ||
      Math.abs(x.height - like.height) - Math.abs(y.height - like.height) ||
      Math.abs(x.bandwidth - like.bandwidth) - Math.abs(y.bandwidth - like.bandwidth))[0];
}

/** Identity of a segment across MPD refreshes. */
function keyOf(s: Segment): string {
  return s.url + "@" + (s.range ? s.range.start + "-" + s.range.end : "");
}

/** Live state of a track: segments seen, end of its last media segment, and its Period. */
interface LiveTrack {
  seen: Set<string>,
  end: number,
  period?: number
}

export class MPDLoader extends Loader {
  mpdUrl: string;
  private protectedTracks = new Set<Track>();
  private textFormats = new Map<Track, TextFormat>();
  /** First-period representation of each track. A refresh of a live MPD finds the track's segments with it. */
  private repOf = new Map<Track, Rep>();
  /** Start of the Period of each segment, for live refreshes (a new Period restarts the timeline). */
  private periodOf = new WeakMap<Segment, number>();

  private live = false;
  /** Where a live MPD is read again (MPD Location, else the final URL). */
  private refreshUrl = "";
  private updateSeconds = 2;
  private liveTracks = new Map<Track, LiveTrack>();
  private liveTimer?: ReturnType<typeof setTimeout>;
  private liveEnded = false;
  private liveSeconds = 0;
  private lastNew = 0;
  /** SegmentTemplate@duration live: how far back the window starts (seconds). More when the user records from the start. */
  private liveBack = LIVE_BACK_SECONDS;
  /** The current recording starts at the start of the window, not at the live edge. */
  private fromStart = false;
  private refreshErrors = 0;

  constructor(source: string, referer: string | undefined) {
    super(source, referer);
    this.mpdUrl = source;
    this.progressMode = 1;
    this.remux = true;
  }

  claimedUrls(): string[] {
    return [...super.claimedUrls(), this.mpdUrl];
  }

  async start() {
    if (this.protectedTracks.has(this.videoTrack) || (this.audioTrack && this.protectedTracks.has(this.audioTrack))) {
      Log(LogType.WARN, "#mpd", "the chosen track is protected (DRM, ContentProtection): not downloaded");
      this.interruptDownload("The chosen track is DRM-protected (ContentProtection); StreamDL does not download protected streams.");
      return;
    }
    if (this.live) {
      // The window moved since the listing. Old segments are gone from the server.
      this.liveEnded = false;
      this.liveSeconds = 0;
      this.refreshErrors = 0;
      this.lastNew = Date.now();
      this.fromStart = await liveFromStart();
      this.liveBack = this.fromStart ? LIVE_MAX_SECONDS : LIVE_BACK_SECONDS;
      try {
        await this.refresh(true);
      } catch (e: any) {
        this.interruptDownload("Could not read the playlist: " + (e?.message ?? e));
        return;
      }
    }
    await super.start();
    if (this.isOpen())
      this.schedule();
  }

  /** Reads and parses the MPD. */
  private async load(url: string) {
    await hooks.host.setReferer([url], this.referer);
    const res = await safeFetch(url, this.referer);
    const finalUrl = res.url || url;   // relative BaseURLs resolve against the final URL after redirects
    const doc = new DOMParser().parseFromString(await res.text(), "application/xml");
    const mpd = doc.documentElement;
    if (!mpd || mpd.localName !== "MPD" || doc.getElementsByTagName("parsererror").length > 0)
      throw new Error("not an MPD");
    const dynamic = mpd.getAttribute("type") === "dynamic";
    let clock: LiveClock | undefined;
    if (dynamic) {
      const ast = Date.parse(mpd.getAttribute("availabilityStartTime") ?? "");
      clock = { now: Date.now() / 1000, ast: isFinite(ast) ? ast / 1000 : 0, depth: isoDuration(mpd.getAttribute("timeShiftBufferDepth")) };
    }
    const location = kid(mpd, "Location")?.textContent?.trim();
    return { mpd, finalUrl, dynamic, clock, location: location ? new URL(location, finalUrl).href : finalUrl };
  }

  async fetch(tabTitle?: string) {
    const { mpd, finalUrl, dynamic, clock, location } = await this.load(this.mpdUrl);
    this.live = dynamic;
    this.refreshUrl = location;
    const update = isoDuration(mpd.getAttribute("minimumUpdatePeriod"));
    const periods = await this.periods(mpd, finalUrl, clock);
    this.build(periods);
    if (dynamic) {
      const seg = this.videoTrack?.segments.find(s => s.duration)?.duration;
      this.updateSeconds = Math.max(1, Math.min(10, update || seg || 2));
      Log(LogType.TRACE, "#mpd", "live MPD (type=dynamic): it is recorded until it becomes static or is stopped");
    }
    this.updateSize();

    this.fileName = (
      decodeURIComponent(this.mpdUrl.split(/[?#]/)[0]).match(/([^\/]+)\.mpd$/i)?.[1] || "dash"
    ) + ".mp4";
    await super.fetch(tabTitle);
  }

  private async periods(mpd: Element, mpdUrl: string, clock?: LiveClock): Promise<Period[]> {
    const total = isoDuration(mpd.getAttribute("mediaPresentationDuration"));
    const mpdBase = this.base(mpd, mpdUrl);
    const els = kids(mpd, "Period");
    if (els.length === 0)
      throw new Error("MPD has no Period");

    // Period timing (seconds): @start, else the end of the previous Period.
    // @duration, else until the next start or the end.
    const starts: (number | undefined)[] = els.map(p => isoDuration(p.getAttribute("start")));
    const durs: (number | undefined)[] = els.map(p => isoDuration(p.getAttribute("duration")));
    for (let i = 0; i < els.length; i++)
      if (starts[i] === undefined)
        starts[i] = i === 0 ? 0 : (durs[i - 1] !== undefined && starts[i - 1] !== undefined ? starts[i - 1]! + durs[i - 1]! : undefined);
    for (let i = 0; i < els.length; i++)
      if (durs[i] === undefined && starts[i] !== undefined) {
        const next = starts[i + 1];
        durs[i] = next !== undefined ? next - starts[i]! : (total !== undefined ? total - starts[i]! : undefined);
      }

    const out: Period[] = [];
    for (let i = 0; i < els.length; i++) {
      const period = els[i];
      const periodBase = this.base(period, mpdBase);
      const duration = durs[i] ?? NaN;
      const start = starts[i] ?? 0;
      const reps: Rep[] = [];
      const jobs: Promise<void>[] = [];
      for (const [asIndex, as] of kids(period, "AdaptationSet").entries()) {
        const asBase = this.base(as, periodBase);
        const asProtected = kids(as, "ContentProtection").length > 0;
        const main = kids(as, "Role").some(r => r.getAttribute("value") === "main");
        for (const r of kids(as, "Representation")) {
          const kind = kindOf(as, r);
          if (kind === "other") {
            Log(LogType.TRACE, "#mpd", "skipped AdaptationSet " + (as.getAttribute("id") ?? "") + " (" + (inherit([r, as], "mimeType") ?? as.getAttribute("contentType") ?? "?") + "): not video, audio or text");
            break;
          }
          const codecs = inherit([r, as], "codecs") ?? "";
          const rep: Rep = {
            kind, id: r.getAttribute("id") ?? "",
            bandwidth: Number(r.getAttribute("bandwidth") ?? 0),
            width: Number(inherit([r, as], "width") ?? 0),
            height: Number(inherit([r, as], "height") ?? 0),
            codecs, mime: inherit([r, as], "mimeType") ?? "",
            lang: as.getAttribute("lang") ?? r.getAttribute("lang") ?? "",
            label: kid(r, "Label")?.textContent?.trim() || kid(as, "Label")?.textContent?.trim() || as.getAttribute("label") || "",
            main, asIndex, isProtected: asProtected || kids(r, "ContentProtection").length > 0,
            muxedAudio: kind === "video" && codecs.split(",").some(c => AUDIO_CODEC.test(c.trim())),
            pto: 0, segments: []
          };
          reps.push(rep);
          const repBase = this.base(r, asBase);
          jobs.push(this.segmentsOf(rep, [r, as, period], repBase, start, duration, clock).then(s => { rep.segments = s; }));
        }
      }
      // SegmentBase representations need their index (one small range request each).
      const results = await Promise.allSettled(jobs);
      results.forEach((r, j) => {
        if (r.status === "rejected")
          Log(LogType.WARN, "#mpd", "representation " + reps[j].id + " of period " + i + " skipped: " + (r.reason?.message ?? r.reason));
      });
      const ok = reps.filter(r => r.segments.length > 0);
      for (const r of ok)
        for (const s of r.segments) {
          this.periodOf.set(s, start);
          if (r.kind === "text")   // cue times are relative to the Period start (stpp, wvtt: media time, so without the PTO)
            s.offset = start - (["stpp", "wvtt"].includes(textFormat(r)) ? r.pto : 0);
        }
      out.push({ start, duration, reps: ok });
    }
    return out;
  }

  /** The first BaseURL of the element, resolved against `parent`, or `parent`. Other BaseURLs are alternative CDNs. */
  private base(el: Element, parent: string): string {
    const b = kid(el, "BaseURL")?.textContent?.trim();
    return b ? new URL(b, parent).href : parent;
  }

  /**
   * Init and media segments of one representation in one period. `levels`: Representation, AdaptationSet, Period.
   * Live (`clock`): SegmentTemplate@duration gives the segments that are complete now, SegmentTimeline r=-1 ends now.
   */
  private async segmentsOf(rep: Rep, levels: Element[], base: string, periodStart: number, periodDuration: number, clock?: LiveClock): Promise<Segment[]> {
    // The segment information of the most specific level sets the scheme.
    // The same element type on outer levels gives defaults (for example timescale or media template).
    let scheme: string | undefined;
    for (const el of levels) {
      scheme = ["SegmentTemplate", "SegmentList", "SegmentBase"].find(n => kid(el, n));
      if (scheme)
        break;
    }
    const chain = scheme ? levels.map(l => kid(l, scheme!)).filter((e): e is Element => !!e) : [];
    const a = (name: string) => inherit(chain, name);
    const timescale = Number(a("timescale") ?? 1) || 1;
    const pto = Number(a("presentationTimeOffset") ?? 0);
    rep.pto = pto / timescale;
    const initEl = chain.map(e => kid(e, "Initialization")).find(Boolean);
    const timeline = chain.map(e => kid(e, "SegmentTimeline")).find(Boolean);
    const vars = { RepresentationID: rep.id, Bandwidth: rep.bandwidth };
    const out: Segment[] = [];
    const init = (url: string, r?: { start: number, end: number }) => out.push({ url, range: r, alotted: false });
    /** Presentation time (seconds from the MPD start) of media time `t`. */
    const at = (t: number) => periodStart + (t - pto) / timescale;
    /** Media time of the live edge, for an open end. */
    const edge = clock ? pto + (clock.now - clock.ast - periodStart) * timescale : NaN;

    /** (time, duration) of each segment from a SegmentTimeline, in timescale units. */
    const fromTimeline = (tl: Element) => {
      const list: { t: number, d: number }[] = [];
      const ss = kids(tl, "S");
      let t = 0;
      ss.forEach((s, j) => {
        if (s.hasAttribute("t"))
          t = Number(s.getAttribute("t"));
        const d = Number(s.getAttribute("d"));
        let r = Number(s.getAttribute("r") ?? 0);
        if (r < 0) {
          const next = ss[j + 1]?.getAttribute("t");
          const end = next != null ? Number(next) : isFinite(periodDuration) ? pto + periodDuration * timescale : edge;
          if (!isFinite(end))
            throw new Error("SegmentTimeline: open repeat (r=-1) without a known end");
          // Live: only segments that are complete at the edge.
          r = (clock && next == null ? Math.floor((end - t) / d + 1e-9) : Math.ceil((end - t) / d - 1e-9)) - 1;
        }
        for (let k = 0; k <= r; k++) {
          list.push({ t, d });
          t += d;
        }
      });
      return list;
    };

    if (scheme === "SegmentTemplate") {
      const media = a("media");
      if (!media)
        throw new Error("SegmentTemplate without @media");
      const startNumber = Number(a("startNumber") ?? 1);
      const initT = a("initialization");
      if (initT)
        init(new URL(fillTemplate(initT, vars), base).href);
      else if (initEl?.getAttribute("sourceURL"))
        init(new URL(fillTemplate(initEl.getAttribute("sourceURL")!, vars), base).href, range(initEl.getAttribute("range")));
      let list: { t: number, d: number, n: number }[];
      if (timeline)
        list = fromTimeline(timeline).map((s, i) => ({ ...s, n: startNumber + i }));
      else {
        const d = Number(a("duration"));
        if (!d)
          throw new Error("SegmentTemplate has neither @duration nor a SegmentTimeline");
        const endNumber = a("endNumber");
        const total = isFinite(periodDuration) ? periodDuration * timescale : Infinity;
        let first = 0;
        let count: number;
        if (endNumber !== undefined)
          count = Number(endNumber) - startNumber + 1;
        else if (isFinite(total))
          count = Math.ceil(total / d - 1e-6);
        else if (clock) {
          // Segments complete at the live edge, at most LIVE_BACK_SECONDS (or the time-shift window) back.
          count = Math.max(0, Math.floor((edge - pto) / d + 1e-9));
          const back = Math.min(clock.depth ?? LIVE_BACK_SECONDS, this.liveBack) * timescale;
          first = Math.max(0, count - Math.max(1, Math.ceil(back / d)));
        } else
          throw new Error("SegmentTemplate@duration with an unknown period duration");
        if (clock && isFinite(edge))
          count = Math.min(count, Math.max(0, Math.floor((edge - pto) / d + 1e-9)));
        list = [];
        for (let i = first; i < count; i++)
          list.push({ t: pto + i * d, d: Math.min(d, total - i * d), n: startNumber + i });
      }
      list.forEach(s => out.push({
        url: new URL(fillTemplate(media, { ...vars, Number: s.n, Time: s.t }), base).href,
        alotted: false, duration: s.d / timescale, time: at(s.t)
      }));
    } else if (scheme === "SegmentList") {
      if (initEl)
        init(initEl.getAttribute("sourceURL") ? new URL(initEl.getAttribute("sourceURL")!, base).href : base, range(initEl.getAttribute("range")));
      const urls = chain.map(e => kids(e, "SegmentURL")).find(l => l.length > 0) ?? [];
      let durs: number[];
      if (timeline)
        durs = fromTimeline(timeline).map(s => s.d / timescale);
      else {
        const d = Number(a("duration") ?? 0) / timescale;
        durs = urls.map(() => d);
        // @duration is nominal. If the list is longer than the period, divide the period equally.
        if (isFinite(periodDuration) && urls.length > 0 && (!d || urls.length * d > periodDuration + d))
          durs = urls.map(() => periodDuration / urls.length);
      }
      let t = periodStart;
      urls.forEach((u, i) => {
        const duration = durs[i] ?? durs[durs.length - 1];
        out.push({
          url: u.getAttribute("media") ? new URL(u.getAttribute("media")!, base).href : base,
          range: range(u.getAttribute("mediaRange")), alotted: false, duration, time: t
        });
        t += duration;
      });
    } else if (scheme === "SegmentBase" && a("indexRange")) {
      const index = range(a("indexRange"));
      if (!index)
        throw new Error("SegmentBase: bad indexRange");
      await hooks.host.setReferer([base], this.referer);
      const { bytes, total } = await this.readRange(base, index);
      const initRange = range(initEl?.getAttribute("range")) ?? { start: 0, end: index.start - 1 };
      init(base, initRange);
      let t = periodStart;
      if (isCues(bytes)) {
        // WebM: the Cues list the clusters. The init range gives the unit of their times.
        const w = webmInit((await this.readRange(base, initRange)).bytes);
        const cues = parseCues(bytes);
        const seconds = (ticks: number) => ticks * w.nsPerTick / 1e9;
        const end = isFinite(periodDuration) ? periodDuration : w.duration !== undefined ? seconds(w.duration) : NaN;
        cues.forEach((c, i) => {
          const start = w.segmentData + c.pos;
          // The last cluster ends where the Cues start (Cues at the end), else at the end of the file.
          const last = index.start > start ? index.start - 1 : total - 1;
          const stop = i + 1 < cues.length ? w.segmentData + cues[i + 1].pos - 1 : last;
          if (!isFinite(stop))
            throw new Error("WebM: the size of the file is unknown (no Content-Range)");
          const duration = i + 1 < cues.length ? seconds(cues[i + 1].time - c.time) : Math.max(0, end - seconds(c.time));
          out.push({ url: base, range: { start, end: stop }, alotted: false, duration, time: t });
          t += duration;
        });
      } else
        for (const s of parseSidx(bytes, index.start)) {
          out.push({ url: base, range: s.range, alotted: false, duration: s.duration, time: t });
          t += s.duration;
        }
    } else {
      // No segment information (or SegmentBase without an index): the BaseURL is one full file.
      out.push({ url: base, alotted: false, duration: isFinite(periodDuration) ? periodDuration : 0, time: periodStart });
    }
    return out;
  }

  /** The bytes of a range of a file, and the size of the file (NaN when unknown). A server can ignore the Range header. */
  private async readRange(url: string, r: { start: number, end: number }): Promise<{ bytes: Uint8Array, total: number }> {
    const res = await safeFetch(url, this.referer, { headers: { Range: `bytes=${r.start}-${r.end}` } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (res.status === 200)
      return { bytes: bytes.subarray(r.start, r.end + 1), total: bytes.length };
    return { bytes, total: Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1]) || NaN };
  }

  /** The segments of a track over all periods: from `like`, continued by the matching representation of each later period. */
  private continued(periods: Period[], like: Rep): { segments: Segment[], isProtected: boolean } {
    const segments: Segment[] = [];
    let isProtected = false;
    const first = periods.findIndex(p => p.reps.includes(like));
    periods.slice(Math.max(0, first)).forEach(p => {
      const r = p.reps.includes(like) ? like : pick(p.reps.filter(x => x.kind === like.kind), like);
      if (!r)
        return;
      isProtected ||= r.isProtected;
      const media = r.segments.findIndex(s => s.duration !== undefined);
      // Copies, because one representation can serve many tracks.
      r.segments.forEach((s, j) => {
        const c: Segment = { ...s, discontinuity: segments.length > 0 && j === media ? true : undefined };
        this.periodOf.set(c, this.periodOf.get(s) ?? 0);
        segments.push(c);
      });
    });
    return { segments, isProtected };
  }

  /** Tracks from the periods: the representations of the first period, continued by the matching ones of later periods. */
  private build(periods: Period[]) {
    const tracksOf = (kind: Kind): TrackInfo[] => {
      const first = periods.find(p => p.reps.some(r => r.kind === kind));
      if (!first)
        return [];
      const reps = first.reps.filter(r => r.kind === kind);
      if (kind === "video")
        reps.sort((x, y) => y.bandwidth - x.bandwidth);
      else   // audio, text: Role main first, then AdaptationSets in MPD order, each by bandwidth
        reps.sort((x, y) => Number(y.main) - Number(x.main) || x.asIndex - y.asIndex || y.bandwidth - x.bandwidth);
      return reps.map(rep => ({ name: "", rep, ...this.continued(periods, rep) }));
    };

    const kbps = (b: number) => b ? Math.round(b / 1000) + "k" : "";
    const video = tracksOf("video");
    const audio = tracksOf("audio");
    const text = tracksOf("text");
    const families = new Set(video.map(t => t.rep.codecs.split(".")[0]));
    for (const t of video)
      t.name = [t.rep.height ? t.rep.height + "p" : "", kbps(t.rep.bandwidth), families.size > 1 ? t.rep.codecs.split(".")[0] : ""].filter(Boolean).join(" ") || "Video";
    for (const t of audio)
      t.name = [t.rep.label || t.rep.lang && t.rep.lang !== "und" && t.rep.lang || "", t.rep.codecs.split(".")[0], kbps(t.rep.bandwidth)].filter(Boolean).join(" ") || "Audio";
    for (const t of text)
      t.name = t.rep.label || (t.rep.lang && t.rep.lang !== "und" ? t.rep.lang : "") || "Subtitles";
    // The same name twice (for example one language in two formats): add the format.
    for (const t of text)
      if (text.some(o => o !== t && o.name === t.name))
        t.name += " (" + (textFormat(t.rep) || t.rep.mime || "?") + ")";
    for (const t of [...video, ...audio])
      if (t.isProtected)
        t.name += " [DRM]";
    if (this.live)
      for (const t of video.length > 0 ? video : audio)
        t.name += " [LIVE]";
    if (video.length === 0 && audio.length === 0)
      throw new Error("MPD: no video or audio representation could be loaded");
    if ([...video, ...audio].some(t => t.isProtected))
      Log(LogType.WARN, "#mpd", "content protection (DRM) on some tracks: they are listed but not downloaded");

    // An audio-only MPD gives its audio as the "video" track, as the HLS loader does.
    const videoSources = video.length > 0 ? video : audio;
    const audioSources = video.length > 0 ? audio : [];
    let best = videoSources.findIndex(t => !t.isProtected);
    if (best < 0)
      best = 0;
    const add = (list: Track[], t: TrackInfo) => {
      const track: Track = { name: t.name, segments: t.segments, bandwidth: t.rep.bandwidth || undefined, lang: t.rep.lang || undefined, isDefault: t.rep.main, codecs: t.rep.codecs || undefined };
      list.push(track);
      this.repOf.set(track, t.rep);
      if (t.isProtected)
        this.protectedTracks.add(track);
    };
    videoSources.forEach(t => add(this.muxTracks.videoTracks, t));
    audioSources.forEach(t => add(this.muxTracks.audioTracks, t));
    const none = this.addAudioTrack("None");
    this.videoTrackSelected = best;
    // Sound in the video: no separate audio by default.
    const a = videoSources[best].rep.muxedAudio ? -1 : audioSources.findIndex(t => !t.isProtected);
    this.audioTrackSelected = a >= 0 ? a : none;

    for (const t of text) {
      const format = textFormat(t.rep);
      const track: Track = { name: t.name, segments: t.segments, lang: t.rep.lang };
      if (format === "") {
        track.name += " [not supported]";
        track.unsupported = `the subtitle format (mimeType "${t.rep.mime}", codecs "${t.rep.codecs}") is not supported.`;
      }
      this.textFormats.set(track, format);
      this.repOf.set(track, t.rep);
      this.subtitleTracks.push(track);
    }
  }

  /** Subtitles: WebVTT as for HLS, WebVTT in MP4 and TTML converted to WebVTT. Cue times are relative to their Period start. */
  protected async fetchSubtitle(track: Track): Promise<(origin: number) => string> {
    const format = this.textFormats.get(track);
    if (format === "vtt")
      return super.fetchSubtitle(track);
    const vtts: string[] = [];
    const shifts: number[] = [];
    let timescale: number | undefined;
    const cues: WvttCue[] = [];
    for (const s of track.segments) {
      if (s.duration === undefined && format !== "wvtt")
        continue;   // stpp init segment: no samples (wvtt: it has the timescale)
      let bytes: Uint8Array;
      try {
        bytes = await this.subtitleBytes(s);
      } catch (e) {
        if (!this.subtitleLive)
          throw e;
        Log(LogType.WARN, "#mpd", "live subtitle segment lost: " + s.url);
        continue;
      }
      if (format === "wvtt") {
        timescale = initTimescale(bytes) ?? timescale;
        if (s.duration !== undefined)   // the init segment has no samples
          cues.push(...wvttCues(bytes, timescale).map(c => ({ ...c, start: c.start + (s.offset ?? 0), end: c.end + (s.offset ?? 0) })));
        continue;
      }
      const docs = format === "stpp" ? stppDocuments(bytes) : [new TextDecoder().decode(bytes)];
      for (const d of docs) {
        vtts.push(ttmlToVtt(d));
        shifts.push(s.offset ?? 0);
      }
    }
    // The cues have no time map. Their times count from the Period start. A live recording starts later (`liveShift`).
    if (format === "wvtt")
      return origin => {
        const by = this.liveShift(origin);
        return wvttVtt(cues.map(c => ({ ...c, start: Math.max(0, c.start - by), end: c.end - by })).filter(c => c.end > 0));
      };
    return origin => mergeWebVtt(vtts, 0, shifts.map(x => x - this.liveShift(origin)), !this.subtitleLive);
  }

  // ---- live ------------------------------------------------------------------------------------------------------

  isOpen(): boolean {
    return this.live && !this.liveEnded;
  }

  private schedule() {
    if (this.liveTimer !== undefined)
      return;
    this.liveTimer = setTimeout(async () => {
      try {
        await this.refresh(false);
        this.refreshErrors = 0;
      } catch (e: any) {
        Log(LogType.WARN, "#mpd", "live refresh failed: " + (e?.message ?? e));
        if (++this.refreshErrors >= 5) {
          Log(LogType.WARN, "#mpd", "live: the MPD failed 5 times, the recording ends");
          this.liveEnded = true;
        }
      }
      this.liveTimer = undefined;
      if (this.isOpen())
        this.schedule();
      else
        this.startWorkers();   // ended: save when all segments are in
    }, this.updateSeconds * 1000);
  }

  /**
   * Reads the live MPD again. `initial`: the selected tracks get the current window (start of a recording).
   * Else new segments are appended. A segment that left the window before it was read makes a discontinuity.
   */
  private async refresh(initial: boolean) {
    const { mpd, finalUrl, dynamic, clock, location } = await this.load(this.refreshUrl || this.mpdUrl);
    if (!initial && this.liveEnded)
      return;
    this.refreshUrl = location;
    const periods = await this.periods(mpd, finalUrl, clock);
    const added: string[] = [];
    const text = this.subtitleTracks[this.subtitleSelected];
    const textLike = text && !text.unsupported ? this.repOf.get(text) : undefined;
    if (initial) {
      this.subtitleData.clear();
      this.subtitleLive = !!textLike;
      this.subtitleBase = (this.videoTrack && this.repOf.get(this.videoTrack)?.pto) || 0;
    }
    /** Presentation time of the first video segment of the recording: the subtitle starts there. */
    let videoStart = -Infinity;
    for (const track of [this.videoTrack, this.audioTrack, ...(textLike ? [text] : [])]) {
      const like = track && this.repOf.get(track);
      if (!like)
        continue;
      const isText = track === text;
      const segments = this.continued(periods, like).segments;
      let state = this.liveTracks.get(track);
      if (initial || !state) {
        state = { seen: new Set(), end: -Infinity };
        this.liveTracks.set(track, state);
        track.segments = [];
      }
      let fresh = segments.filter(s => !state!.seen.has(keyOf(s)));
      const media = fresh.filter(s => s.duration !== undefined);
      if (initial && !this.fromStart && dynamic && isText) {
        // The subtitle covers the video span. A segment that ends before it is not read. A file without segments stays.
        const cut = media.find(s => !s.duration || (s.time ?? Infinity) + s.duration > videoStart);
        const at = cut ? fresh.indexOf(cut) : fresh.length;
        const init = fresh.slice(0, at).filter(s => s.duration === undefined).at(-1);
        for (const s of fresh.slice(0, at))
          state.seen.add(keyOf(s));
        fresh = [...(init ? [init] : []), ...fresh.slice(at)];
      } else if (initial && !this.fromStart && dynamic && media.length > LIVE_EDGE_SEGMENTS) {
        // Start at the live edge. The init segment before the first kept segment stays.
        const cut = fresh.indexOf(media[media.length - LIVE_EDGE_SEGMENTS]);
        const init = fresh.slice(0, cut).filter(s => s.duration === undefined).at(-1);
        for (const s of fresh.slice(0, cut))
          state.seen.add(keyOf(s));
        fresh = [...(init ? [init] : []), ...fresh.slice(cut)];
      }
      if (initial && track === this.videoTrack)
        videoStart = fresh.find(s => s.duration !== undefined)?.time ?? -Infinity;
      if (initial)
        Log(LogType.TRACE, "#mpd", `live: the recording starts ${this.fromStart ? "at the start of the window" : "at the live edge"} (${fresh.filter(s => s.duration !== undefined).length} of ${media.length} segments${isText ? ", subtitle" : ""})`);
      const firstMedia = fresh.find(s => s.duration !== undefined);
      if (!isText && firstMedia && state.period !== undefined) {
        const period = this.periodOf.get(firstMedia) ?? 0;
        if (period !== state.period)
          firstMedia.discontinuity = true;
        else if (firstMedia.time !== undefined && firstMedia.time > state.end + 0.5) {
          Log(LogType.WARN, "#mpd", `live: ${(firstMedia.time - state.end).toFixed(1)} s left the MPD before they were read`);
          firstMedia.discontinuity = true;
        } else
          firstMedia.discontinuity = undefined;
      }
      for (const s of fresh) {
        state.seen.add(keyOf(s));
        if (s.duration !== undefined) {
          state.end = (s.time ?? state.end) + s.duration;
          state.period = this.periodOf.get(s) ?? 0;
          if (track === this.videoTrack)
            this.liveSeconds += s.duration;
        }
        track.segments.push(s);
        if (!isText)
          added.push(s.url);
      }
      // The MPD drops old segments, so the subtitle segments are read now.
      if (isText)
        await this.prefetchSubtitle(fresh);
    }
    if (added.length > 0)
      this.lastNew = Date.now();
    if (!dynamic) {
      Log(LogType.TRACE, "#mpd", "live: the MPD is static now, the recording ends");
      this.liveEnded = true;
    } else if (this.liveSeconds >= LIVE_MAX_SECONDS) {
      Log(LogType.WARN, "#mpd", "live: recording limit reached (" + LIVE_MAX_SECONDS + " s), stopping");
      this.liveEnded = true;
    } else if (Date.now() - this.lastNew > LIVE_IDLE_SECONDS * 1000) {
      Log(LogType.WARN, "#mpd", "live: no new segment for " + LIVE_IDLE_SECONDS + " s, the recording ends");
      this.liveEnded = true;
    }
    if (added.length > 0 && !initial) {
      await hooks.host.setReferer([...new Set(added)].filter(u => u.startsWith("http")), this.referer);
      this.updateSize();
      this.startWorkers();
    }
  }

  private endLive() {
    this.liveEnded = true;
    if (this.liveTimer !== undefined)
      clearTimeout(this.liveTimer);
    this.liveTimer = undefined;
  }

  stop() {
    // The live recording ends here. The complete part is saved.
    this.endLive();
    super.stop();
  }

  cancel() {
    this.endLive();
    return super.cancel();
  }

  discard() {
    this.endLive();
    super.discard();
  }

  interruptDownload(reason?: string) {
    this.endLive();
    super.interruptDownload(reason);
  }
}

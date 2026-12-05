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

import { Loader, Segment, Track } from "./Loader";
import { Log, LogType, safeFetch } from "../common";
import { hooks } from "../engine/hooks";

/**
 * MPEG-DASH (.mpd, static/VOD only).
 *
 * One item per MPD. Video representations are the qualities (default: highest bandwidth), audio representations
 * (separate AdaptationSets) the audio tracks, plus a trailing "None". Segment addressing: SegmentTemplate
 * ($RepresentationID$, $Number$, $Time$, $Bandwidth$, %0Nd widths; @duration or SegmentTimeline), SegmentList
 * (media/mediaRange, Initialization sourceURL/range), SegmentBase (indexRange: the sidx is fetched and split into
 * byte-range segments), and a bare BaseURL (one whole file). BaseURL is resolved MPD > Period > AdaptationSet >
 * Representation. Several Periods are concatenated: each track takes the matching representation of every Period
 * (same id, else the closest height/bandwidth); the first segment of each later Period starts a new remux piece
 * (Segment.discontinuity), so timestamps that restart per Period are continued. Every media segment carries its
 * duration, so separate video and audio segments are paired by time in the chunked remux.
 *
 * Content protection (ContentProtection elements) is detected and shown in the track name; such tracks are not
 * downloaded. Live MPDs (type="dynamic") are refused.
 */

const VIDEO_CODEC = /^(avc|hvc|hev|vp0?[89]|av01|mp4v|dvh|dvhe)/i;
const AUDIO_CODEC = /^(mp4a|ac-3|ec-3|opus|flac|vorbis|mp3|alac|dtsc|dtse)/i;
const TEXT_CODEC = /^(stpp|wvtt|tx3g)/i;

type Kind = "video" | "audio" | "other";

interface Rep {
  kind: Kind,
  id: string,
  bandwidth: number,
  width: number,
  height: number,
  codecs: string,
  lang: string,
  label: string,
  main: boolean,
  /** Position of its AdaptationSet in the period. */
  asIndex: number,
  isProtected: boolean,
  /** A video representation whose codecs include audio (sound inside the video segments). */
  muxedAudio: boolean,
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

/** ISO 8601 duration (PnYnMnDTnHnMnS) in seconds; years and months as 365 and 30 days. */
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

/** Fill a SegmentTemplate URL: $RepresentationID$, $Number$, $Time$, $Bandwidth$ (with optional %0Nd), $$. */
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
  // skip anything before the sidx (an indexRange may start a little early)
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

function kindOf(as: Element, rep: Element): Kind {
  const ct = as.getAttribute("contentType");
  if (ct === "video" || ct === "audio")
    return ct;
  if (ct)
    return "other";
  const mime = inherit([rep, as], "mimeType") ?? "";
  const codecs = (inherit([rep, as], "codecs") ?? "").split(",").map(c => c.trim()).filter(Boolean);
  if (codecs.some(c => TEXT_CODEC.test(c)) || /^(text|image)\//.test(mime) || /ttml|vtt/.test(mime))
    return "other";
  if (mime.startsWith("video/") || codecs.some(c => VIDEO_CODEC.test(c)))
    return "video";
  if (mime.startsWith("audio/") || codecs.some(c => AUDIO_CODEC.test(c)))
    return "audio";
  return "other";
}

export class MPDLoader extends Loader {
  mpdUrl: string;
  private protectedTracks = new Set<Track>();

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
    return super.start();
  }

  async fetch(tabTitle?: string) {
    await hooks.host.setReferer([this.mpdUrl], this.referer);
    const res = await safeFetch(this.mpdUrl, this.referer);
    const mpdUrl = res.url || this.mpdUrl;   // relative BaseURLs resolve against the final URL after redirects
    const doc = new DOMParser().parseFromString(await res.text(), "application/xml");
    const mpd = doc.documentElement;
    if (!mpd || mpd.localName !== "MPD" || doc.getElementsByTagName("parsererror").length > 0)
      throw new Error("not an MPD");
    if (mpd.getAttribute("type") === "dynamic")
      throw new Error("live DASH (MPD type=dynamic) is not supported");

    const periods = await this.periods(mpd, mpdUrl);
    this.build(periods);
    this.updateSize();

    this.fileName = (
      decodeURIComponent(this.mpdUrl.split(/[?#]/)[0]).match(/([^\/]+)\.mpd$/i)?.[1] || "dash"
    ) + ".mp4";
    await super.fetch(tabTitle);
  }

  private async periods(mpd: Element, mpdUrl: string): Promise<Period[]> {
    const total = isoDuration(mpd.getAttribute("mediaPresentationDuration"));
    const mpdBase = this.base(mpd, mpdUrl);
    const els = kids(mpd, "Period");
    if (els.length === 0)
      throw new Error("MPD has no Period");

    // Period timing (seconds): @start, else where the previous one ends; @duration, else up to the next start or the end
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
      const reps: Rep[] = [];
      const jobs: Promise<void>[] = [];
      for (const [asIndex, as] of kids(period, "AdaptationSet").entries()) {
        const asBase = this.base(as, periodBase);
        const asProtected = kids(as, "ContentProtection").length > 0;
        const main = kids(as, "Role").some(r => r.getAttribute("value") === "main");
        for (const r of kids(as, "Representation")) {
          const kind = kindOf(as, r);
          if (kind === "other") {
            Log(LogType.TRACE, "#mpd", "skipped AdaptationSet " + (as.getAttribute("id") ?? "") + " (" + (inherit([r, as], "mimeType") ?? as.getAttribute("contentType") ?? "?") + "): not video or audio");
            break;
          }
          const codecs = inherit([r, as], "codecs") ?? "";
          const rep: Rep = {
            kind, id: r.getAttribute("id") ?? "",
            bandwidth: Number(r.getAttribute("bandwidth") ?? 0),
            width: Number(inherit([r, as], "width") ?? 0),
            height: Number(inherit([r, as], "height") ?? 0),
            codecs, lang: as.getAttribute("lang") ?? "", label: kid(as, "Label")?.textContent?.trim() || as.getAttribute("label") || "",
            main, asIndex, isProtected: asProtected || kids(r, "ContentProtection").length > 0,
            muxedAudio: kind === "video" && codecs.split(",").some(c => AUDIO_CODEC.test(c.trim())),
            segments: []
          };
          reps.push(rep);
          const repBase = this.base(r, asBase);
          jobs.push(this.segmentsOf(rep, [r, as, period], repBase, duration).then(s => { rep.segments = s; }));
        }
      }
      // SegmentBase representations need their index fetched (one small range request each)
      const results = await Promise.allSettled(jobs);
      results.forEach((r, j) => {
        if (r.status === "rejected")
          Log(LogType.WARN, "#mpd", "representation " + reps[j].id + " of period " + i + " skipped: " + (r.reason?.message ?? r.reason));
      });
      out.push({ start: starts[i] ?? 0, duration, reps: reps.filter(r => r.segments.length > 0) });
    }
    return out;
  }

  /** The element's first BaseURL resolved against `parent` (others are alternative CDNs), or `parent`. */
  private base(el: Element, parent: string): string {
    const b = kid(el, "BaseURL")?.textContent?.trim();
    return b ? new URL(b, parent).href : parent;
  }

  /** Init and media segments of one representation in one period. `levels`: Representation, AdaptationSet, Period. */
  private async segmentsOf(rep: Rep, levels: Element[], base: string, periodDuration: number): Promise<Segment[]> {
    // The segment information of the most specific level decides the scheme; the same element type on the outer
    // levels supplies defaults (e.g. timescale or media template on the AdaptationSet)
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
    const initEl = chain.map(e => kid(e, "Initialization")).find(Boolean);
    const timeline = chain.map(e => kid(e, "SegmentTimeline")).find(Boolean);
    const vars = { RepresentationID: rep.id, Bandwidth: rep.bandwidth };
    const out: Segment[] = [];
    const init = (url: string, r?: { start: number, end: number }) => out.push({ url, range: r, alotted: false });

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
          const end = next != null ? Number(next) : pto + periodDuration * timescale;
          if (!isFinite(end))
            throw new Error("SegmentTimeline: open repeat (r=-1) without a known end");
          r = Math.ceil((end - t) / d - 1e-9) - 1;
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
      let list: { t: number, d: number }[];
      if (timeline)
        list = fromTimeline(timeline);
      else {
        const d = Number(a("duration"));
        if (!d)
          throw new Error("SegmentTemplate has neither @duration nor a SegmentTimeline");
        const endNumber = a("endNumber");
        if (!isFinite(periodDuration) && endNumber === undefined)
          throw new Error("SegmentTemplate@duration with an unknown period duration");
        const total = isFinite(periodDuration) ? periodDuration * timescale : Infinity;
        const count = endNumber !== undefined ? Number(endNumber) - startNumber + 1 : Math.ceil(total / d - 1e-6);
        list = [];
        for (let i = 0; i < count; i++)
          list.push({ t: pto + i * d, d: Math.min(d, total - i * d) });
      }
      list.forEach((s, i) => out.push({
        url: new URL(fillTemplate(media, { ...vars, Number: startNumber + i, Time: s.t }), base).href,
        alotted: false, duration: s.d / timescale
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
        // @duration is nominal; when the list overshoots the period, spread the period evenly instead
        if (isFinite(periodDuration) && urls.length > 0 && (!d || urls.length * d > periodDuration + d))
          durs = urls.map(() => periodDuration / urls.length);
      }
      urls.forEach((u, i) => out.push({
        url: u.getAttribute("media") ? new URL(u.getAttribute("media")!, base).href : base,
        range: range(u.getAttribute("mediaRange")), alotted: false, duration: durs[i] ?? durs[durs.length - 1]
      }));
    } else if (scheme === "SegmentBase" && a("indexRange")) {
      const index = range(a("indexRange"));
      if (!index)
        throw new Error("SegmentBase: bad indexRange");
      await hooks.host.setReferer([base], this.referer);
      const res = await safeFetch(base, this.referer, { headers: { Range: `bytes=${index.start}-${index.end}` } });
      let bytes = new Uint8Array(await res.arrayBuffer());
      if (res.status === 200)   // the server ignored the Range header
        bytes = bytes.subarray(index.start, index.end + 1);
      init(base, range(initEl?.getAttribute("range")) ?? { start: 0, end: index.start - 1 });
      for (const s of parseSidx(bytes, index.start))
        out.push({ url: base, range: s.range, alotted: false, duration: s.duration });
    } else {
      // No segment information (or SegmentBase without an index): the BaseURL is one whole file
      out.push({ url: base, alotted: false, duration: isFinite(periodDuration) ? periodDuration : 0 });
    }
    return out;
  }

  /** Tracks from the periods: the first period's representations, continued by the matching ones of later periods. */
  private build(periods: Period[]) {
    const pick = (cands: Rep[], like: Rep): Rep | undefined =>
      cands.find(r => r.id !== "" && r.id === like.id) ??
      [...cands].sort((x, y) =>
        (like.lang && (x.lang === like.lang) !== (y.lang === like.lang) ? (x.lang === like.lang ? -1 : 1) : 0) ||
        Math.abs(x.height - like.height) - Math.abs(y.height - like.height) ||
        Math.abs(x.bandwidth - like.bandwidth) - Math.abs(y.bandwidth - like.bandwidth))[0];

    const tracksOf = (kind: Kind): TrackInfo[] => {
      const first = periods.find(p => p.reps.some(r => r.kind === kind));
      if (!first)
        return [];
      const reps = first.reps.filter(r => r.kind === kind);
      if (kind === "video")
        reps.sort((x, y) => y.bandwidth - x.bandwidth);
      else   // audio: Role main first, then AdaptationSets in MPD order, each by bandwidth
        reps.sort((x, y) => Number(y.main) - Number(x.main) || x.asIndex - y.asIndex || y.bandwidth - x.bandwidth);
      return reps.map(rep => {
        const segments: Segment[] = [];
        let isProtected = false;
        periods.slice(periods.indexOf(first)).forEach(p => {
          const r = p === first ? rep : pick(p.reps.filter(x => x.kind === kind), rep);
          if (!r)
            return;
          isProtected ||= r.isProtected;
          const media = r.segments.findIndex(s => s.duration !== undefined);
          // copies: the same representation may serve several tracks
          r.segments.forEach((s, j) => segments.push({ ...s, discontinuity: segments.length > 0 && j === media ? true : undefined }));
        });
        return { name: "", rep, segments, isProtected };
      });
    };

    const kbps = (b: number) => b ? Math.round(b / 1000) + "k" : "";
    const video = tracksOf("video");
    const audio = tracksOf("audio");
    const families = new Set(video.map(t => t.rep.codecs.split(".")[0]));
    for (const t of video)
      t.name = [t.rep.height ? t.rep.height + "p" : "", kbps(t.rep.bandwidth), families.size > 1 ? t.rep.codecs.split(".")[0] : ""].filter(Boolean).join(" ") || "Video";
    for (const t of audio)
      t.name = [t.rep.label || t.rep.lang && t.rep.lang !== "und" && t.rep.lang || "", t.rep.codecs.split(".")[0], kbps(t.rep.bandwidth)].filter(Boolean).join(" ") || "Audio";
    for (const t of [...video, ...audio])
      if (t.isProtected)
        t.name += " [DRM]";
    if (video.length === 0 && audio.length === 0)
      throw new Error("MPD: no video or audio representation could be loaded");
    if ([...video, ...audio].some(t => t.isProtected))
      Log(LogType.WARN, "#mpd", "content protection (DRM) on some tracks: they are listed but not downloaded");

    // An audio-only MPD offers its audio as the "video" track, as the HLS loader does
    const videoSources = video.length > 0 ? video : audio;
    const audioSources = video.length > 0 ? audio : [];
    let best = videoSources.findIndex(t => !t.isProtected);
    if (best < 0)
      best = 0;
    videoSources.forEach(t => {
      const id = this.addVideoTrack(t.name);
      this.muxTracks.videoTracks[id].segments = t.segments;
      this.muxTracks.videoTracks[id].bandwidth = t.rep.bandwidth || undefined;
      if (t.isProtected)
        this.protectedTracks.add(this.muxTracks.videoTracks[id]);
    });
    audioSources.forEach(t => {
      const id = this.addAudioTrack(t.name);
      this.muxTracks.audioTracks[id].segments = t.segments;
      this.muxTracks.audioTracks[id].bandwidth = t.rep.bandwidth || undefined;
      if (t.isProtected)
        this.protectedTracks.add(this.muxTracks.audioTracks[id]);
    });
    const none = this.addAudioTrack("None");
    this.videoTrackSelected = best;
    // Sound inside the video: no separate audio by default
    const a = videoSources[best].rep.muxedAudio ? -1 : audioSources.findIndex(t => !t.isProtected);
    this.audioTrackSelected = a >= 0 ? a : none;
  }
}

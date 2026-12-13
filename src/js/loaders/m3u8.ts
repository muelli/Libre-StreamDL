/**
 * Copyright (C) 2020 Hari Saksena <antiquete@proton.me>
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

import { Manifest, Parser } from "m3u8-parser";

import { LIVE_EDGE_SEGMENTS, Loader, Segment, Track, liveFromStart } from "./Loader";
import { Log, LogType, safeFetch } from "../common";
import { hooks } from "../engine/hooks";

const VIDEO_CODEC = /^(avc|hvc|hev|vp0?[89]|av01|mp4v|dvh|dvhe)/i;
const AUDIO_CODEC = /^(mp4a|ac-3|ec-3|opus|flac|vorbis|mp3|alac)/i;
/** A live recording stops after this much media. The user can stop it earlier. */
const LIVE_MAX_SECONDS = 4 * 3600;

function codecKinds(codecs: string | undefined): { video: boolean, audio: boolean } | null {
  if (!codecs)
    return null;
  const list = codecs.split(",").map(c => c.trim());
  return { video: list.some(c => VIDEO_CODEC.test(c)), audio: list.some(c => AUDIO_CODEC.test(c)) };
}

function parse(text: string): Manifest {
  const parser = new Parser();
  parser.push(text);
  parser.end();
  return parser.manifest;
}

/** IV of an AES-128 segment: the explicit IV (four 32-bit words from m3u8-parser), else the media sequence number. */
function ivOf(iv: Uint32Array | undefined, seq: number): Uint8Array {
  const out = new Uint8Array(16);
  const view = new DataView(out.buffer);
  if (iv && iv.length === 4)
    iv.forEach((w, i) => view.setUint32(i * 4, w));
  else {
    view.setUint32(8, Math.floor(seq / 2 ** 32));
    view.setUint32(12, seq >>> 0);
  }
  return out;
}

/** Data of a media playlist other than its segments. */
interface MediaInfo {
  segments: Segment[],
  /** No EXT-X-ENDLIST and not VOD: more segments will come. */
  live: boolean,
  /** Encryption other than plain AES-128 with a key URL (SAMPLE-AES, FairPlay/Widevine/PlayReady key formats). */
  protection?: string,
  targetDuration: number
}

/** The media playlist of a track and how far it was read (live refresh). */
interface Source {
  url: string,
  live: boolean,
  ended: boolean,
  lastSeq: number,
  lastMap: string,
  seconds: number,
  targetDuration: number
}

/**
 * HLS: a media playlist (one stream) or a master playlist.
 * A master playlist becomes ONE item. Its video layers are the video qualities, best first.
 * Audio tracks come from EXT-X-MEDIA audio renditions and from audio-only layers (CODECS without video).
 * A last "None" audio track is for streams that have sound in the video.
 * EXT-X-MEDIA subtitle renditions (segmented WebVTT) become subtitles. The selected one goes into the MP4.
 * The segment workers decrypt AES-128 segments (EXT-X-KEY with a key URL).
 * SAMPLE-AES and DRM key formats get the mark " [DRM]" and are not downloaded.
 * Live and event playlists (no EXT-X-ENDLIST) are recorded. The playlist is read again at each target duration.
 * Recording stops at EXT-X-ENDLIST, when the user stops it, or at LIVE_MAX_SECONDS.
 */
export class M3U8Loader extends Loader {
  playlistUrl: string;
  manifest?: Manifest;
  /** Playlists of this item (variants, renditions). They must not show as separate items. */
  playlistUrls: string[] = [];
  private sources = new Map<Track, Source>();
  private protectedTracks = new Set<Track>();
  private liveTimer?: ReturnType<typeof setTimeout>;
  private liveEnded = false;

  constructor(source: string, referer: string | undefined) {
    super(source, referer);

    this.playlistUrl = source;
    this.progressMode = 1;
    this.remux = true;
  }

  claimedUrls(): string[] {
    return [...super.claimedUrls(), ...this.playlistUrls];
  }

  private async fetchText(url: string): Promise<string> {
    return await (await safeFetch(url, this.referer)).text();
  }

  /**
   * Segments of a media playlist after media sequence number `afterSeq`.
   * The fMP4 init segment (EXT-X-MAP) goes before the first segment that needs it, unless it is `lastMap`.
   */
  private mediaInfo(manifest: Manifest, playlistUrl: string, afterSeq = -1, lastMap = ""): MediaInfo & { lastMap: string } {
    const out: Segment[] = [];
    let previousOffset = 0;
    let protection: string | undefined;
    const keyOf = (key: any, seq: number): Segment["key"] => {
      if (!key)
        return undefined;
      if (String(key.method).toUpperCase() !== "AES-128") {
        protection ??= key.method;
        return undefined;
      }
      return { uri: new URL(key.uri, playlistUrl).href, iv: ivOf(key.iv, seq) };
    };
    const first = Number((manifest as any).mediaSequence ?? 0);
    (manifest.segments ?? []).forEach((s, i) => {
      const seq = first + i;
      let range = undefined;
      if (s.byterange) {
        const length = s.byterange.length;
        const offset = s.byterange.offset ?? previousOffset;
        previousOffset = offset + length;
        range = { start: offset, end: offset + (length - 1) };
      }
      if (seq <= afterSeq)
        return;
      const map = (s as any).map as { uri: string, byterange?: { length: number, offset: number }, key?: any } | undefined;
      if (map) {
        const id = map.uri + "@" + (map.byterange ? map.byterange.offset + "+" + map.byterange.length : "");
        if (id !== lastMap) {
          lastMap = id;
          out.push({
            url: new URL(map.uri, playlistUrl).href,
            range: map.byterange && { start: map.byterange.offset, end: map.byterange.offset + map.byterange.length - 1 },
            alotted: false,
            key: keyOf(map.key, seq)
          });
        }
      }
      out.push({
        url: new URL(s.uri, playlistUrl).href, range, alotted: false, duration: s.duration, seq,
        key: keyOf((s as any).key, seq),
        discontinuity: !!(s as any).discontinuity || undefined
      });
    });
    const cp = (manifest as any).contentProtection;
    if (cp && Object.keys(cp).length > 0)
      protection ??= Object.keys(cp).join(",");
    return {
      segments: out, lastMap, protection,
      live: !(manifest as any).endList && (manifest as any).playlistType !== "VOD",
      targetDuration: Number((manifest as any).targetDuration) || 6
    };
  }

  private async fetchMedia(url: string): Promise<MediaInfo & { lastMap: string }> {
    this.playlistUrls.push(url);
    return this.mediaInfo(parse(await this.fetchText(url)), url);
  }

  /** Gives a track its segments, and keeps its playlist (for live refresh) and protection. */
  private attach(track: Track, url: string, info: MediaInfo & { lastMap: string }) {
    track.segments = info.segments;
    const last = info.segments.filter(s => s.seq !== undefined).at(-1);
    this.sources.set(track, {
      url, live: info.live, ended: !info.live, lastSeq: last?.seq ?? -1, lastMap: info.lastMap,
      seconds: info.segments.reduce((t, s) => t + (s.duration ?? 0), 0), targetDuration: info.targetDuration
    });
    if (info.protection) {
      this.protectedTracks.add(track);
      track.name += " [DRM]";
    }
  }

  async fetch(tabTitle?: string) {
    try {
      await hooks.host.setReferer([this.playlistUrl], this.referer);
      this.playlistUrls.push(this.playlistUrl);
      this.manifest = parse(await this.fetchText(this.playlistUrl));
      const m = this.manifest;

      if (m.playlists && m.playlists.length > 0)
        await this.fromMaster(m);
      else {
        // A single media playlist is one stream. Its audio, if any, is in the segments.
        const info = this.mediaInfo(m, this.playlistUrl);
        const id = this.addVideoTrack(info.live ? "Stream [LIVE]" : "Stream");
        this.attach(this.muxTracks.videoTracks[id], this.playlistUrl, info);
        this.videoTrackSelected = id;
        this.addAudioTrack("Auto");
      }
      if ([...this.protectedTracks].length > 0)
        Log(LogType.WARN, "#m3u8", "SAMPLE-AES or DRM key format on some tracks: they are listed but not downloaded");
      if ([...this.sources.values()].some(s => s.live))
        Log(LogType.TRACE, "#m3u8", "live playlist (no EXT-X-ENDLIST): it is recorded until it ends or is stopped");

      this.updateSize();

      this.fileName = (
        decodeURIComponent(this.playlistUrl.split(/[?#]/)[0]).match(/([^\/]+\.m3u8)/)?.[1] ||
        "stream.m3u8"
      ).replace(".m3u8", ".mp4");

      await super.fetch(tabTitle);
    } catch (error: any) {
      console.error("Error fetching playlist:", error.message);
      throw error;
    }
  }

  private async fromMaster(m: Manifest) {
    type Layer = { name: string, url: string, bandwidth: number, height: number, kind: "video" | "audio" | "both", audioGroup?: string, attrs: string, aac: boolean, info?: MediaInfo & { lastMap: string } };
    const layers: Layer[] = [];
    // The I-frame playlists are for fast seek in players. They are no stream of their own.
    for (const f of (m as any).iFramePlaylists ?? [])
      if (f.uri)
        this.playlistUrls.push(new URL(f.uri, this.playlistUrl).href);

    const families = new Set(m.playlists!.map(p => String((p.attributes as any)?.CODECS ?? "").split(",").map(c => c.trim()).find(c => VIDEO_CODEC.test(c))?.split(".")[0]).filter(Boolean));
    for (const p of m.playlists!) {
      const attrs: any = p.attributes ?? {};
      const kinds = codecKinds(attrs.CODECS);
      let kind: Layer["kind"];
      if (kinds)
        kind = kinds.video ? (kinds.audio ? "both" : "video") : "audio";
      else
        kind = attrs.RESOLUTION ? "video" : "both";   // no CODECS and no RESOLUTION: the segments decide below
      const bw = Number(attrs["AVERAGE-BANDWIDTH"] ?? attrs.BANDWIDTH ?? 0);
      const fps = Number(attrs["FRAME-RATE"] ?? 0);
      const height = attrs.RESOLUTION ? Number(attrs.RESOLUTION.height) : 0;
      const res = height ? `${height}p${fps > 31 ? Math.round(fps) : ""}` : "";
      const family = families.size > 1 ? String(attrs.CODECS ?? "").split(",").map((c: string) => c.trim()).find((c: string) => VIDEO_CODEC.test(c))?.split(".")[0] : "";
      const hdr = attrs["VIDEO-RANGE"] && attrs["VIDEO-RANGE"] !== "SDR" ? attrs["VIDEO-RANGE"] : "";
      const url = new URL(p.uri, this.playlistUrl).href;
      // One video playlist can have a variant for each audio group. Keep one: AAC, else the lowest bandwidth.
      // Redundant streams (backups) have the same attributes and another URL. Keep the first.
      const same = JSON.stringify([attrs.BANDWIDTH, attrs.RESOLUTION, attrs.CODECS, attrs.AUDIO, attrs["FRAME-RATE"]]);
      const twin = layers.find(l => l.url === url || l.attrs === same);
      const aac = /mp4a/i.test(attrs.CODECS ?? "");
      if (twin && (twin.attrs === same || twin.aac || (!aac && twin.bandwidth <= bw)))
        continue;
      const layer: Layer = {
        name: [res, bw ? (bw >= 1e6 ? (bw / 1e6).toFixed(1) + "M" : Math.round(bw / 1000) + "k") : "", family, hdr].filter(Boolean).join(" ") || "Layer " + (layers.length + 1),
        url, bandwidth: bw, height, kind, audioGroup: attrs.AUDIO, attrs: same, aac
      };
      if (twin)
        layers[layers.indexOf(twin)] = layer;
      else
        layers.push(layer);
    }

    // Audio and subtitle renditions with a playlist, one for each URL. Groups often share a playlist.
    type Rendition = { name: string, url: string, group: string, isDefault: boolean, language?: string, info?: MediaInfo & { lastMap: string } };
    const renditionsOf = (type: string): Rendition[] => {
      const out: Rendition[] = [];
      const groups: any = (m.mediaGroups as any)?.[type] ?? {};
      for (const group of Object.keys(groups))
        for (const name of Object.keys(groups[group])) {
          const r = groups[group][name];
          if (!r.uri)
            continue;
          const url = new URL(r.uri, this.playlistUrl).href;
          const known = out.find(x => x.url === url);
          if (known) {
            known.isDefault ||= !!r.default;
            continue;
          }
          const lang = r.language && !name.toLowerCase().includes(String(r.language).toLowerCase()) ? ` (${r.language})` : "";
          out.push({ name: name + lang, url, group, isDefault: !!r.default, language: r.language });
        }
      // The same name in many groups: add the audio codec of the group, else the group id.
      const codecOf = (group: string) => {
        const codecs = String(m.playlists!.map(p => p.attributes as any).find(a => a?.AUDIO === group)?.CODECS ?? "");
        const a = codecs.split(",").map(x => x.trim()).find(x => AUDIO_CODEC.test(x)) ?? "";
        return /^mp4a\.40\.(5|29)$/i.test(a) ? "HE-AAC" : /^mp4a/i.test(a) ? "AAC" : /^ec-3/i.test(a) ? "E-AC-3" : a.toUpperCase();
      };
      const dup = out.filter(r => out.some(o => o !== r && o.name === r.name));
      const base = new Map(dup.map(r => [r, r.name]));
      const tag = new Map(dup.map(r => [r, codecOf(r.group)]));
      for (const r of dup) {
        const clash = !tag.get(r) || dup.some(o => o !== r && base.get(o) === base.get(r) && tag.get(o) === tag.get(r));
        r.name += clash ? ` [${r.group}]` : ` (${tag.get(r)})`;
      }
      return out;
    };
    const renditions = renditionsOf("AUDIO");
    const subtitles = renditionsOf("SUBTITLES");

    // Fetch all playlists that have segments (a few small playlists).
    const all: { url: string, info?: MediaInfo & { lastMap: string } }[] = [...layers, ...renditions, ...subtitles];
    await hooks.host.setReferer(all.map(x => x.url), this.referer);
    const results = await Promise.allSettled(all.map(x => this.fetchMedia(x.url)));
    results.forEach((r, i) => {
      if (r.status === "fulfilled")
        all[i].info = r.value;
      else
        Log(LogType.WARN, "#m3u8", "variant playlist failed: " + all[i].url + ": " + r.reason);
    });
    const has = (x: { info?: MediaInfo }) => !!x.info && x.info.segments.length > 0;

    // Layers without CODECS/RESOLUTION: if the first segment has an audio file name, it is an audio layer.
    for (const l of layers)
      if (!l.url.includes("#") && l.kind === "both" && has(l) && /\.(aac|mp3|ac3|ec3|m4a|flac|opus)(\?|$)/i.test(l.info!.segments[0].url))
        l.kind = "audio";

    // Video layers, best first (height, then bandwidth).
    const videoLayers = layers.filter(l => l.kind !== "audio" && has(l)).sort((a, b) => (b.height - a.height) || (b.bandwidth - a.bandwidth));
    const audioLayers = layers.filter(l => l.kind === "audio" && has(l));
    if (videoLayers.length === 0 && audioLayers.length === 0)
      throw new Error("master playlist: none of the variant playlists could be loaded");

    // Audio tracks: renditions first, then audio-only layers, then "None".
    const audioSources: { name: string, url: string, info: MediaInfo & { lastMap: string }, group?: string, isDefault?: boolean, bandwidth?: number, lang?: string }[] = [
      ...renditions.filter(has).map(r => ({ name: r.name, url: r.url, info: r.info!, group: r.group, isDefault: r.isDefault, lang: r.language })),
      ...audioLayers.map(l => ({ name: "Audio " + l.name, url: l.url, info: l.info!, bandwidth: l.bandwidth || undefined }))
    ];

    // Video tracks. An audio-only master (no video layers) gives its audio as the "video" track.
    const videoSources = videoLayers.length > 0 ? videoLayers : audioLayers;
    if (videoLayers.length === 0)
      audioSources.length = 0;
    videoSources.forEach(l => {
      const id = this.addVideoTrack(l.name + (l.info!.live ? " [LIVE]" : ""));
      this.attach(this.muxTracks.videoTracks[id], l.url, l.info!);
      this.muxTracks.videoTracks[id].bandwidth = l.bandwidth || undefined;   // total of the variant, including audio renditions
    });
    for (const a of audioSources) {
      const id = this.addAudioTrack(a.name);
      const t = this.muxTracks.audioTracks[id];
      this.attach(t, a.url, a.info);
      Object.assign(t, { bandwidth: a.bandwidth, lang: a.lang, group: a.group, isDefault: a.isDefault });
    }
    const noneId = this.addAudioTrack("None");

    for (const s of subtitles.filter(has)) {
      const track: Track = { name: s.name, segments: s.info!.segments, lang: s.language };
      this.subtitleTracks.push(track);
      this.attach(track, s.url, s.info!);
    }

    // CEA-608/708 closed captions are in the video data (EXT-X-MEDIA TYPE=CLOSED-CAPTIONS). They are listed, but not extracted.
    const closed: any = (m.mediaGroups as any)?.["CLOSED-CAPTIONS"] ?? {};
    const seen = new Set<string>();
    for (const group of Object.keys(closed))
      for (const [name, r] of Object.entries<any>(closed[group])) {
        const id = [name, r.instreamId, r.language].join("|");
        if (seen.has(id))
          continue;
        seen.add(id);
        this.subtitleTracks.push({
          name: `${name} (${/^SERVICE/i.test(r.instreamId ?? "") ? "CEA-708" : "CEA-608"}) [not supported]`, segments: [], lang: r.language,
          unsupported: "closed captions inside the video (CEA-608/708) are not extracted yet."
        });
      }

    // Defaults: the best quality without protection. If it needs audio, its audio rendition
    // (DEFAULT=YES in its group first, else the first audio track).
    let best = this.muxTracks.videoTracks.findIndex(t => !this.protectedTracks.has(t));
    if (best < 0)
      best = 0;
    this.videoTrackSelected = best;
    const chosen = videoSources[best];
    let audio = noneId;
    if (audioSources.length > 0 && videoLayers.length > 0 && chosen.kind !== "audio") {
      const inGroup = audioSources.map((a, i) => ({ a, i })).filter(x => x.a.group !== undefined && x.a.group === chosen.audioGroup);
      const own = (inGroup.find(x => x.a.isDefault) ?? inGroup[0])?.i ?? -1;
      if (own >= 0)
        audio = own;
      else if (chosen.kind === "video" || (chosen.kind === "both" && audioLayers.length > 0))
        audio = 0;
    }
    this.audioTrackSelected = audio;
  }

  // ---- protection and live ----------------------------------------------------------------------------------------

  async start() {
    if (this.protectedTracks.has(this.videoTrack) || (this.audioTrack && this.protectedTracks.has(this.audioTrack))) {
      Log(LogType.WARN, "#m3u8", "the chosen track is protected (SAMPLE-AES / DRM): not downloaded");
      this.interruptDownload("The chosen track is DRM-protected (SAMPLE-AES or a DRM key format); StreamDL does not download protected streams.");
      return;
    }
    if (this.liveSources().length > 0) {
      try {
        await this.liveWindow(await liveFromStart());
      } catch (e: any) {
        this.interruptDownload("Could not read the playlist: " + (e?.message ?? e));
        return;
      }
    }
    await super.start();
    if (this.isOpen())
      this.schedule();
  }

  /**
   * Reads the live playlists of the selected tracks again: the window moved since the listing.
   * The recording starts LIVE_EDGE_SEGMENTS before the live edge, or at the start of the window (`fromStart`).
   */
  private async liveWindow(fromStart: boolean) {
    this.liveEnded = false;
    let seconds = 0;
    for (const track of [this.videoTrack, this.audioTrack]) {
      const src = track && this.sources.get(track);
      if (!src || !src.live)
        continue;
      const manifest = parse(await this.fetchText(src.url));
      let info = this.mediaInfo(manifest, src.url);
      const media = info.segments.filter(s => s.seq !== undefined);
      if (!fromStart && info.live && media.length > LIVE_EDGE_SEGMENTS)
        info = this.mediaInfo(manifest, src.url, media[media.length - LIVE_EDGE_SEGMENTS - 1].seq!);
      const kept = info.segments.filter(s => s.seq !== undefined);
      Log(LogType.TRACE, "#m3u8", `live: the recording starts ${fromStart ? "at the start of the window" : "at the live edge"} (${kept.length} of ${media.length} segments)`);
      track.segments = info.segments;
      Object.assign(src, {
        ended: !info.live, lastSeq: kept.at(-1)?.seq ?? src.lastSeq, lastMap: info.lastMap,
        seconds: kept.reduce((t, s) => t + (s.duration ?? 0), 0), targetDuration: info.targetDuration
      });
      seconds = Math.max(seconds, src.seconds);
    }
    await this.liveSubtitleWindow(fromStart, seconds);
    this.updateSize();
  }

  /** The selected subtitle track if its playlist is live. */
  private liveSubtitle(): { track: Track, src: Source } | undefined {
    const track = this.subtitleTracks[this.subtitleSelected];
    const src = track && this.sources.get(track);
    return track && src?.live ? { track, src } : undefined;
  }

  /**
   * The subtitle of a live recording. It starts as much before the live edge as the video, and one segment more
   * (its segments may be longer or shorter). The cues before the video start are cut when the file is written.
   * The segments are read now, because the playlist drops them.
   */
  private async liveSubtitleWindow(fromStart: boolean, seconds: number) {
    this.subtitleData.clear();
    this.subtitleLive = false;
    const sub = this.liveSubtitle();
    if (!sub)
      return;
    try {
      const info = this.mediaInfo(parse(await this.fetchText(sub.src.url)), sub.src.url);
      const media = info.segments.filter(s => s.seq !== undefined);
      let from = 0;
      if (!fromStart) {
        let have = 0;
        from = media.length;
        while (from > 0 && have < seconds + info.targetDuration)
          have += media[--from].duration ?? info.targetDuration;
      }
      sub.track.segments = media.slice(from);
      Object.assign(sub.src, { ended: !info.live, lastSeq: media.at(-1)?.seq ?? sub.src.lastSeq, targetDuration: info.targetDuration });
      this.subtitleLive = true;
      await this.prefetchSubtitle(sub.track.segments);
    } catch (e: any) {
      Log(LogType.WARN, "#m3u8", "live subtitle playlist failed: " + (e?.message ?? e));
    }
  }

  /** Reads the playlist of the live subtitle again and keeps the new segments. */
  private async refreshSubtitle() {
    const sub = this.liveSubtitle();
    if (!sub || sub.src.ended || !this.subtitleLive)
      return;
    try {
      const info = this.mediaInfo(parse(await this.fetchText(sub.src.url)), sub.src.url, sub.src.lastSeq);
      const media = info.segments.filter(s => s.seq !== undefined);
      if (this.liveEnded)
        return;
      sub.track.segments.push(...media);
      sub.src.lastSeq = media.at(-1)?.seq ?? sub.src.lastSeq;
      if (!info.live)
        sub.src.ended = true;
      await this.prefetchSubtitle(media);
    } catch (e: any) {
      Log(LogType.WARN, "#m3u8", "live subtitle refresh failed: " + (e?.message ?? e));
    }
  }

  private liveSources(): Source[] {
    return [this.videoTrack, this.audioTrack].map(t => t && this.sources.get(t)).filter((s): s is Source => !!s && s.live);
  }

  isOpen(): boolean {
    return !this.liveEnded && this.liveSources().some(s => !s.ended);
  }

  private schedule() {
    if (this.liveTimer !== undefined)
      return;
    const target = Math.min(...this.liveSources().map(s => s.targetDuration));
    const interval = Math.max(1, Math.min(10, isFinite(target) ? target : 6)) * 1000;
    this.liveTimer = setTimeout(async () => {
      try {
        await this.refresh();
      } catch (e: any) {
        Log(LogType.WARN, "#m3u8", "live refresh failed: " + (e?.message ?? e));
      }
      this.liveTimer = undefined;
      if (this.isOpen())
        this.schedule();
      else
        this.startWorkers();   // ended: save when all segments are in
    }, interval);
  }

  /** Reads the live playlists of the selected tracks again and adds the new segments. */
  private async refresh() {
    const added: string[] = [];
    for (const track of [this.videoTrack, this.audioTrack]) {
      const src = track && this.sources.get(track);
      if (!src || !src.live || src.ended)
        continue;
      const info = this.mediaInfo(parse(await this.fetchText(src.url)), src.url, src.lastSeq, src.lastMap);
      if (this.liveEnded || src.ended)
        return;
      const media = info.segments.filter(s => s.seq !== undefined);
      if (media.length > 0 && src.lastSeq >= 0 && media[0].seq! > src.lastSeq + 1) {
        Log(LogType.WARN, "#m3u8", `live: segments ${src.lastSeq + 1}..${media[0].seq! - 1} left the playlist before they were read`);
        media[0].discontinuity = true;
      }
      for (const s of info.segments) {
        track.segments.push(s);
        added.push(s.url, ...(s.key ? [s.key.uri] : []));
      }
      if (media.length > 0)
        src.lastSeq = media.at(-1)!.seq!;
      src.lastMap = info.lastMap;
      src.seconds += media.reduce((t, s) => t + (s.duration ?? 0), 0);
      if (!info.live)
        src.ended = true;
      if (src.seconds >= LIVE_MAX_SECONDS) {
        Log(LogType.WARN, "#m3u8", "live: recording limit reached (" + LIVE_MAX_SECONDS + " s), stopping");
        src.ended = true;
      }
    }
    await this.refreshSubtitle();
    if (added.length > 0) {
      await hooks.host.setReferer(added.filter(u => u.startsWith("http")), this.referer);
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

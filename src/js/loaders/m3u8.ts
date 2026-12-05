/**
 * Copyright (C) 2020 Hari Saksena <antiquete@proton.me>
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

import { Manifest, Parser } from "m3u8-parser";

import { Loader } from "./Loader";
import { Log, LogType, safeFetch } from "../common";
import { hooks } from "../engine/hooks";

interface Segment {
  url: string,
  range?: { start: number, end: number },
  alotted: boolean,
  persistent?: boolean,
  /** EXTINF seconds (media segments only; the chunked remux groups video and audio segments by time with it). */
  duration?: number
}

const VIDEO_CODEC = /^(avc|hvc|hev|vp0?[89]|av01|mp4v|dvh|dvhe)/i;
const AUDIO_CODEC = /^(mp4a|ac-3|ec-3|opus|flac|vorbis|mp3|alac)/i;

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

/**
 * HLS: a media playlist (one stream) or a master playlist.
 *
 * A master playlist becomes ONE item. Its video layers are the video qualities; its audio comes from EXT-X-MEDIA
 * audio renditions and from audio-only layers (a STREAM-INF whose CODECS have no video, e.g. Akamai's separate
 * audio layer), offered as audio tracks, with a trailing "None" for streams whose video already carries sound.
 */
export class M3U8Loader extends Loader {
  playlistUrl: string;
  manifest?: Manifest;
  /** Playlists that belong to this item (variants, renditions), kept so they are not listed on their own. */
  playlistUrls: string[] = [];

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

  /** Segments of a media playlist, with the fMP4 init segment (EXT-X-MAP) in front of the first segment that needs it. */
  private mediaSegments(manifest: Manifest, playlistUrl: string): Segment[] {
    const out: Segment[] = [];
    let previousOffset = 0;
    let lastMap = "";
    for (const s of manifest.segments ?? []) {
      const map = (s as any).map as { uri: string, byterange?: { length: number, offset: number } } | undefined;
      if (map && map.uri !== lastMap) {
        lastMap = map.uri;
        out.push({
          url: new URL(map.uri, playlistUrl).href,
          range: map.byterange && { start: map.byterange.offset, end: map.byterange.offset + map.byterange.length - 1 },
          alotted: false
        });
      }
      let range = undefined;
      if (s.byterange) {
        const length = s.byterange.length;
        const offset = s.byterange.offset ?? previousOffset;
        previousOffset = offset + length;
        range = { start: offset, end: offset + (length - 1) };
      }
      out.push({ url: new URL(s.uri, playlistUrl).href, range, alotted: false, duration: s.duration });
    }
    return out;
  }

  private async fetchMedia(url: string): Promise<Segment[]> {
    this.playlistUrls.push(url);
    const manifest = parse(await this.fetchText(url));
    return this.mediaSegments(manifest, url);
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
        // A single media playlist: one stream (its audio, if any, is inside the segments)
        const id = this.addVideoTrack("Stream");
        this.muxTracks.videoTracks[id].segments = this.mediaSegments(m, this.playlistUrl);
        this.videoTrackSelected = id;
        this.addAudioTrack("Auto");
      }

      this.updateSize();

      // Approximate file name from url
      this.fileName = (
        decodeURIComponent(this.playlistUrl.split(/[?#]/)[0]).match(/([^\/]+\.m3u8)/)?.[1] ||
        "stream.m3u8"
      ).replace(".m3u8", ".mp4");

      // Signal fetched
      await super.fetch(tabTitle);
    } catch (error: any) {
      console.error("Error fetching playlist:", error.message);
      throw error;
    }
  }

  private async fromMaster(m: Manifest) {
    type Layer = { name: string, url: string, bandwidth: number, kind: "video" | "audio" | "both", audioGroup?: string, segments: Segment[] };
    const layers: Layer[] = [];

    for (const p of m.playlists!) {
      const attrs: any = p.attributes ?? {};
      const kinds = codecKinds(attrs.CODECS);
      let kind: Layer["kind"];
      if (kinds)
        kind = kinds.video ? (kinds.audio ? "both" : "video") : "audio";
      else
        kind = attrs.RESOLUTION ? "video" : "both";   // no CODECS, no RESOLUTION: decided below from the segments
      const bw = Number(attrs["AVERAGE-BANDWIDTH"] ?? attrs.BANDWIDTH ?? 0);
      const res = attrs.RESOLUTION ? `${attrs.RESOLUTION.height}p` : "";
      layers.push({
        name: [res, bw ? Math.round(bw / 1000) + "k" : ""].filter(Boolean).join(" ") || "Layer " + (layers.length + 1),
        url: new URL(p.uri, this.playlistUrl).href, bandwidth: bw, kind, audioGroup: attrs.AUDIO, segments: []
      });
    }

    // Audio renditions with their own playlist
    const renditions: { name: string, url: string, group: string, isDefault: boolean, segments: Segment[] }[] = [];
    const groups: any = m.mediaGroups?.AUDIO ?? {};
    for (const group of Object.keys(groups))
      for (const name of Object.keys(groups[group]))
        if (groups[group][name].uri)
          renditions.push({ name: `${name}`, url: new URL(groups[group][name].uri, this.playlistUrl).href, group, isDefault: !!groups[group][name].default, segments: [] });

    // Fetch everything that has segments (a few small playlists)
    const all = [...layers, ...renditions];
    await hooks.host.setReferer(all.map(x => x.url), this.referer);
    const results = await Promise.allSettled(all.map(x => this.fetchMedia(x.url)));
    results.forEach((r, i) => {
      if (r.status === "fulfilled")
        all[i].segments = r.value;
      else
        Log(LogType.WARN, "#m3u8", "variant playlist failed: " + all[i].url + ": " + r.reason);
    });

    // Layers without CODECS/RESOLUTION: a first segment named like an audio file is an audio layer
    for (const l of layers)
      if (!l.url.includes("#") && l.kind === "both" && l.segments.length > 0 && /\.(aac|mp3|ac3|ec3|m4a|flac|opus)(\?|$)/i.test(l.segments[0].url))
        l.kind = "audio";

    const videoLayers = layers.filter(l => l.kind !== "audio" && l.segments.length > 0);
    const audioLayers = layers.filter(l => l.kind === "audio" && l.segments.length > 0);
    if (videoLayers.length === 0 && audioLayers.length === 0)
      throw new Error("master playlist: none of the variant playlists could be loaded");

    // Audio tracks: renditions first, then audio-only layers, then "None"
    const audioSources: { name: string, segments: Segment[], group?: string }[] = [
      ...renditions.filter(r => r.segments.length > 0).map(r => ({ name: r.name, segments: r.segments, group: r.group })),
      ...audioLayers.map(l => ({ name: "Audio " + l.name, segments: l.segments }))
    ];

    // Video tracks; an audio-only master (no video layers) offers its audio as the "video" track
    const videoSources = videoLayers.length > 0 ? videoLayers : audioLayers;
    if (videoLayers.length === 0)
      audioSources.length = 0;
    let best = 0;
    videoSources.forEach((l, i) => {
      const id = this.addVideoTrack(l.name);
      this.muxTracks.videoTracks[id].segments = l.segments;
      if (l.bandwidth > videoSources[best].bandwidth)
        best = i;
    });
    for (const a of audioSources) {
      const id = this.addAudioTrack(a.name);
      this.muxTracks.audioTracks[id].segments = a.segments;
    }
    const noneId = this.addAudioTrack("None");

    // Defaults: highest quality; its audio rendition (or the first audio track) if it needs one
    this.videoTrackSelected = best;
    const chosen = videoSources[best];
    let audio = noneId;
    if (audioSources.length > 0 && videoLayers.length > 0 && chosen.kind !== "audio") {
      const own = audioSources.findIndex(a => a.group !== undefined && a.group === chosen.audioGroup && true);
      if (own >= 0)
        audio = own;
      else if (chosen.kind === "video" || (chosen.kind === "both" && audioLayers.length > 0))
        audio = 0;
    }
    this.audioTrackSelected = audio;
  }
}

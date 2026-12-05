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

import { Downloadable } from "../Downloadable";
import { FileTypes } from "../FileTypes";
import { DownloadStates } from "../DownloadStates";
import { Log, LogType } from "../common";
import { listScratch } from "../loaders/Scratch";
import { EngineHost, hooks } from "./hooks";

/** A response the detection layer (background) decided is downloadable. */
export interface DetectedReq {
  id: string;
  source: string;
  referer: string | undefined;
  tabId: number;
  tabTitle?: string;
  fileType: FileTypes;
}

/** Strip query and fragment: players re-sign URLs, the path identifies the resource. */
function norm(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

function errStr(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ""}` : String(e);
}

/**
 * Owns all Downloadables and the commands on them. Independent of where it runs (see EngineHost).
 */
export class Engine {
  Downloadables: Downloadable[] = [];
  /** Playlists and segments that belong to a listed item and must not be listed again. */
  private claimed = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(host: EngineHost) {
    hooks.host = host;
  }

  /** Detections are processed one at a time so a master playlist claims its variants before they are seen. */
  detected(req: DetectedReq): Promise<void> {
    const run = this.queue.then(() => this.add(req)).catch(e => Log(LogType.ERROR, req.id, "detected() threw: " + errStr(e)));
    this.queue = run;
    return run;
  }

  private async add(req: DetectedReq) {
    if (this.claimed.has(norm(req.source)) || this.Downloadables.some(d => d && norm(d.source) == norm(req.source))) {
      Log(LogType.TRACE, req.id, "SKIP (already listed or part of a listed playlist)");
      return;
    }
    const id = this.Downloadables.length;
    let d: Downloadable;
    try {
      d = new Downloadable(id, req.source, req.tabId, req.fileType, req.referer, (type, data) => hooks.host.emit({ type, data }));
    } catch (e) {
      Log(LogType.ERROR, req.id, "Downloadable constructor threw for " + req.source + ": " + errStr(e));
      return;
    }
    this.Downloadables.push(d);
    hooks.host.emit({ type: "entryAdded", data: { downloadId: id, entry: d.serialize() } });
    Log(LogType.SUCCESS, req.id, "LISTING", req.fileType !== FileTypes.VIDEO_M3U8_INLINE && { source: req.source, type: req.fileType });
    try {
      await hooks.host.setReferer([req.source], req.referer);
    } catch (e) {
      Log(LogType.WARN, req.id, "could not set the Referer for " + req.source + ": " + errStr(e));
    }
    await d.start0(req.tabTitle);
    for (const u of d.loader.claimedUrls())
      this.claimed.add(norm(u));
  }

  remove(id: number) {
    this.Downloadables[id]?.destroy();
    delete this.Downloadables[id];
  }

  private item(id: number): Downloadable {
    const d = this.Downloadables[id];
    if (!d)
      throw new Error("no such item: " + id);
    return d;
  }

  select(id: number, videoTrack: number, audioTrack: number, subtitle?: number) {
    const loader = this.item(id).loader;
    if (subtitle !== undefined && subtitle !== null && !isNaN(Number(subtitle)))
      loader.subtitleSelected = Math.max(-1, Math.min(Number(subtitle), loader.subtitleTracks.length - 1));
    loader.videoTrackSelected = Math.max(0, Math.min(Number(videoTrack), loader.muxTracks.videoTracks.length - 1));
    loader.audioTrackSelected = Math.max(0, Math.min(Number(audioTrack), loader.muxTracks.audioTracks.length - 1));
    loader.updateSize();
  }

  waitFor(id: number, stateName: string, timeoutMs = 30000): Promise<any> {
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      const tick = () => {
        const d = this.Downloadables[id];
        if (d && (DownloadStates as any)[d.state] === stateName)
          return resolve(d.serialize());
        if (Date.now() - t0 > timeoutMs)
          return reject(new Error(`timeout waiting for ${stateName}; state is ${d ? (DownloadStates as any)[d.state] : "missing"}`));
        setTimeout(tick, 100);
      };
      tick();
    });
  }

  /** Popup commands and the test/control API share one entry point. */
  async handle(cmd: any): Promise<any> {
    const id = cmd.id !== undefined ? Number(cmd.id) : undefined;
    switch (cmd.op) {
      case "detected": await this.detected(cmd.req); return;
      case "start": this.item(id!).startDownload(); return;
      case "pause": this.item(id!).pauseDownload(); return;
      case "stop": this.item(id!).stopDownload(); return;
      case "remove": this.remove(id!); return;
      case "rename": this.item(id!).loader.fileName = cmd.fileName; return;
      case "select": this.select(id!, cmd.video, cmd.audio, cmd.subtitle); return;
      case "dump":
        for (const d of this.Downloadables)
          if (d)
            hooks.host.emit({ type: "entryAdded", data: { downloadId: d.id, entry: d.serialize() } });
        return;
      case "list": return this.Downloadables.filter(Boolean).map(d => d.serialize());
      case "get": return this.Downloadables[id!]?.serialize() ?? null;
      case "waitFor": return this.waitFor(id!, cmd.state, cmd.timeoutMs);
      case "logs": return ((globalThis as any).__streamdlLogs ?? []).slice(-(cmd.n ?? 200));
      case "clearLogs": ((globalThis as any).__streamdlLogs ?? []).length = 0; return;
      case "scratch": return listScratch();
      default: throw new Error("unknown engine command: " + cmd.op);
    }
  }
}

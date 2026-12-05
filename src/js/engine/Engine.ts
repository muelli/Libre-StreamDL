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

import { Downloadable } from "../Downloadable";
import { FileTypes } from "../FileTypes";
import { DownloadStates } from "../DownloadStates";
import { Log, LogType, safeFilename } from "../common";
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
  /** How it was found: "media"/"xhr"/"other" (network request type), "dom" (media element in the page), "inline", "api". */
  via?: string;
  /** Total size from the response headers, when known. */
  size?: number;
}

/** States that take one of the `maxDownloads` slots. */
const ACTIVE = new Set([DownloadStates.INITIALIZING, DownloadStates.STARTED]);
const FILE_TYPES = new Set([FileTypes.VIDEO_FILE, FileTypes.AUDIO_FILE]);
const STREAM_TYPES = new Set([FileTypes.VIDEO_M3U8_REMOTE, FileTypes.VIDEO_M3U8_INLINE, FileTypes.VIDEO_DASH_XML, FileTypes.VIDEO_DASH_JSON]);
/** Media files below this size are tracking pixels, ad beacons, UI sounds or probes, not downloads (settings: minFileSize). */
export const MIN_FILE_SIZE = 64 * 1024;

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
  /** Playlists and segments that belong to a listed item and must not be listed again (url -> item id). */
  private claimed = new Map<string, number>();
  /** Tabs whose page plays through MediaSource (blob: src): files fetched by script there are segments. */
  private mseTabs = new Set<number>();
  /** Tabs whose page uses EME (MediaKeys attached): their streams are marked as probably DRM-protected. */
  private drmTabs = new Set<number>();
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

  private async minFileSize(): Promise<number> {
    try {
      const v = Number((await hooks.host.getSettings() as any).minFileSize);
      return Number.isFinite(v) && v >= 0 ? v : MIN_FILE_SIZE;
    } catch {
      return MIN_FILE_SIZE;
    }
  }

  private async add(req: DetectedReq) {
    const key = norm(req.source);
    // one item per resource and tab; segments/variants of any listed item are never listed
    if (this.claimed.has(key) || this.Downloadables.some(d => d && d.tabId == req.tabId && norm(d.source) == key)) {
      Log(LogType.TRACE, req.id, "SKIP (already listed in this tab or part of a listed playlist)");
      return;
    }
    const isFile = FILE_TYPES.has(req.fileType);
    if (isFile && req.via == "xhr" && this.mseTabs.has(req.tabId)) {
      Log(LogType.TRACE, req.id, "SKIP (file fetched by script on a MediaSource page: a segment) " + req.source);
      return;
    }
    const minSize = isFile ? await this.minFileSize() : 0;
    if (isFile && req.size !== undefined && req.size >= 0 && req.size < minSize) {
      Log(LogType.TRACE, req.id, `SKIP (small file, ${req.size} < ${minSize} bytes) ` + req.source);
      return;
    }
    const id = this.Downloadables.length;
    let d: Downloadable;
    try {
      d = new Downloadable(id, req.source, req.tabId, req.fileType, req.referer, (type, data) => {
        hooks.host.emit({ type, data });
        // a download ended or paused: a queued one may start
        if (type === "entryUpdated" && !ACTIVE.has(data.entry.state))
          this.schedulePump();
      });
    } catch (e) {
      Log(LogType.ERROR, req.id, "Downloadable constructor threw for " + req.source + ": " + errStr(e));
      return;
    }
    d.via = req.via ?? "";
    d.drmPage = STREAM_TYPES.has(req.fileType) && this.drmTabs.has(req.tabId);
    try {
      await hooks.host.setReferer([req.source], req.referer);
    } catch (e) {
      Log(LogType.WARN, req.id, "could not set the Referer for " + req.source + ": " + errStr(e));
    }
    if (isFile && req.size === undefined) {
      // size unknown (found in the page, or no Content-Length): ask first, so tiny files never show up
      this.Downloadables.push(d);   // reserve the id; not announced yet
      await d.start0(req.tabTitle);
      const size = d.loader.progress.totalBytes;
      if (d.state == DownloadStates.FAILED || (size >= 0 && size < minSize)) {
        Log(LogType.TRACE, req.id, d.state == DownloadStates.FAILED ? "SKIP (not reachable) " + req.source : `SKIP (small file, ${size} < ${minSize} bytes) ` + req.source);
        d.destroy();
        delete this.Downloadables[id];
        return;
      }
      d.announced = true;
      hooks.host.emit({ type: "entryAdded", data: { downloadId: id, entry: d.serialize() } });
      Log(LogType.SUCCESS, req.id, "LISTING", { source: req.source, type: req.fileType, via: req.via, size });
      return;
    }
    this.Downloadables.push(d);
    d.announced = true;
    hooks.host.emit({ type: "entryAdded", data: { downloadId: id, entry: d.serialize() } });
    Log(LogType.SUCCESS, req.id, "LISTING", req.fileType !== FileTypes.VIDEO_M3U8_INLINE && { source: req.source, type: req.fileType, via: req.via });
    await d.start0(req.tabTitle);
    // not its own URL: the same playlist in another tab is that tab's item (dedupe per tab above)
    for (const u of d.loader.claimedUrls())
      if (norm(u) !== key && !this.claimed.has(norm(u)))
        this.claimed.set(norm(u), id);
  }

  remove(id: number) {
    const d = this.Downloadables[id];
    if (!d)
      return;
    d.destroy();
    delete this.Downloadables[id];
    for (const [u, owner] of this.claimed)
      if (owner === id)
        this.claimed.delete(u);
    hooks.host.emit({ type: "entryRemoved", data: { downloadId: id, tabId: d.tabId } });
  }

  private inactive(d: Downloadable): boolean {
    return [DownloadStates.FETCHING, DownloadStates.IDLE, DownloadStates.FAILED].includes(d.state);
  }

  /** The tab loaded a new page: forget its per-page state and drop its items that were not downloaded. */
  private clearTab(tabId: number) {
    this.mseTabs.delete(tabId);
    this.drmTabs.delete(tabId);
    for (const d of this.Downloadables)
      if (d && d.tabId === tabId && this.inactive(d)) {
        Log(LogType.TRACE, "#" + d.id, "REMOVE (tab navigated) " + d.source);
        this.remove(d.id);
      }
  }

  /** The page plays a MediaSource (blob:) stream: script-fetched files of this tab are its segments. */
  private mse(tabId: number) {
    this.mseTabs.add(tabId);
    for (const d of this.Downloadables)
      if (d && d.tabId === tabId && d.via == "xhr" && FILE_TYPES.has(d.type) && this.inactive(d)) {
        Log(LogType.TRACE, "#" + d.id, "REMOVE (segment of a MediaSource player) " + d.source);
        this.remove(d.id);
      }
  }

  /** The page attached MediaKeys (EME): mark its streams. Nothing is decrypted or worked around. */
  private drm(tabId: number) {
    this.drmTabs.add(tabId);
    for (const d of this.Downloadables)
      if (d && d.tabId === tabId && STREAM_TYPES.has(d.type) && !d.drmPage) {
        d.drmPage = true;
        d.update();
      }
  }

  /** Runs after detections already queued, so a page change never races its own items. */
  private queued(f: () => void): Promise<void> {
    const run = this.queue.then(f).catch(e => Log(LogType.ERROR, "#ENGINE", "queued op threw: " + errStr(e)));
    this.queue = run;
    return run;
  }

  private item(id: number): Downloadable {
    const d = this.Downloadables[id];
    if (!d)
      throw new Error("no such item: " + id);
    return d;
  }

  private async maxDownloads(): Promise<number> {
    try {
      return Math.max(1, Number((await hooks.host.getSettings()).maxDownloads) || 3);
    } catch {
      return 3;
    }
  }

  private activeCount(): number {
    return this.Downloadables.filter(d => d && ACTIVE.has(d.state)).length;
  }

  /** Start, resume or (when `maxDownloads` are running) queue a download. */
  private async start(d: Downloadable) {
    if (ACTIVE.has(d.state) || d.state == DownloadStates.FETCHING || d.state == DownloadStates.QUEUED)
      return;
    if (d.state != DownloadStates.PAUSED && this.activeCount() >= await this.maxDownloads()) {
      Log(LogType.TRACE, "#" + d.id, "QUEUED (maximum number of downloads running)");
      d.queue();
      return;
    }
    d.startDownload();
  }

  private pumpTimer?: ReturnType<typeof setTimeout>;
  private schedulePump() {
    this.pumpTimer ??= setTimeout(() => { this.pumpTimer = undefined; void this.pump(); }, 0);
  }

  /** Start queued downloads (oldest first) while slots are free. */
  private async pump() {
    const max = await this.maxDownloads();
    for (const d of this.Downloadables)
      if (d && d.state == DownloadStates.QUEUED && this.activeCount() < max)
        d.startDownload();
  }

  private rename(d: Downloadable, fileName: string) {
    const old = d.loader.fileName;
    const ext = old.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? "";
    let name = safeFilename(String(fileName ?? "").trim());
    if (!name)
      return;
    if (ext && !name.toLowerCase().endsWith(ext.toLowerCase()))
      name += ext;
    d.loader.fileName = name;
    d.update();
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
      case "start": return this.start(this.item(id!));
      case "pause": this.item(id!).pauseDownload(); return;
      case "stop": this.item(id!).stopDownload(); return;
      case "cancel": return this.item(id!).cancelDownload();
      case "remove": this.remove(id!); return;
      case "clearTab": return this.queued(() => this.clearTab(Number(cmd.tabId)));
      case "mse": return this.queued(() => this.mse(Number(cmd.tabId)));
      case "drm": return this.queued(() => this.drm(Number(cmd.tabId)));
      case "tabs": return { mse: [...this.mseTabs], drm: [...this.drmTabs] };
      case "rename": this.rename(this.item(id!), cmd.fileName); return;
      case "select": this.select(id!, cmd.video, cmd.audio, cmd.subtitle); return;
      case "dump":
        for (const d of this.Downloadables)
          if (d?.announced)
            hooks.host.emit({ type: "entryAdded", data: { downloadId: d.id, entry: d.serialize() } });
        return;
      case "list": return this.Downloadables.filter(d => d?.announced).map(d => d.serialize());
      case "get": return this.Downloadables[id!]?.serialize() ?? null;
      case "waitFor": return this.waitFor(id!, cmd.state, cmd.timeoutMs);
      case "logs": return ((globalThis as any).__streamdlLogs ?? []).slice(-(cmd.n ?? 200));
      case "clearLogs": ((globalThis as any).__streamdlLogs ?? []).length = 0; return;
      case "scratch": return listScratch();
      default: throw new Error("unknown engine command: " + cmd.op);
    }
  }
}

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

import { M3U8Loader } from "./loaders/m3u8";
import { FileLoader } from "./loaders/file";
import { FileTypes } from "./FileTypes";
import { DownloadStates } from "./DownloadStates";
import { Loader } from "./loaders/Loader";
import { M3U8ELoader } from "./loaders/m3u8e";
import { JSONDASH } from "./loaders/jsondash";
import { MPDLoader } from "./loaders/mpd";
import { Log, LogType } from "./common";

function extOf(url: string, known: string[]): string | undefined {
  try {
    const e = new URL(url).pathname.match(/\.([A-Za-z0-9]{2,4})$/)?.[1]?.toLowerCase();
    return e && known.includes(e) ? e : undefined;
  } catch {
    return undefined;
  }
}

export class Downloadable {
  id: number;
  source: string;
  tabId: number;
  type: FileTypes;
  loader: Loader;
  /** How it was detected (see DetectedReq.via). */
  via = "";
  /** The page uses EME: this stream is probably DRM-protected (marked only). */
  drmPage = false;

  private _state: any;
  private _signalSender: (signalType: string, signalData: any) => void;

  constructor(id: number, source: string, tabId: number, type: FileTypes, referer: string | undefined, signalSender: (signalType: string, signalData: any) => void) {
    this.id = id;
    this.source = source;
    this.tabId = tabId;
    this.type = type;
    this._signalSender = signalSender;

    // Set loader
    let ext = "";
    switch (this.type) {
      case FileTypes.VIDEO_M3U8_REMOTE:
        this.loader = new M3U8Loader(this.source, referer);
        break;
      case FileTypes.VIDEO_M3U8_INLINE:
        this.loader = new M3U8ELoader(this.source, referer);
        break;
      case FileTypes.VIDEO_FILE:
        ext = extOf(source, ["mp4", "webm", "mkv", "mov", "m4v", "ogv"]) ?? "mp4";
        this.loader = new FileLoader(this.source, referer, ext);
        break;
      case FileTypes.AUDIO_FILE:
        ext = extOf(source, ["mp3", "m4a", "aac", "ogg", "oga", "opus", "flac", "wav", "weba"]) ?? "mp3";
        this.loader = new FileLoader(this.source, referer, ext);
        break;
      case FileTypes.SUB_VTT:
        ext = "vtt";
        this.loader = new FileLoader(this.source, referer, ext);
        break;
      case FileTypes.SUB_SRT:
        ext = "srt";
        this.loader = new FileLoader(this.source, referer, ext);
        break;
      case FileTypes.SUB_TTML:
        ext = "ttml";
        this.loader = new FileLoader(this.source, referer, ext);
        break;
      case FileTypes.VIDEO_DASH_XML:
        this.loader = new MPDLoader(this.source, referer);
        break;
      case FileTypes.VIDEO_DASH_JSON:
        this.loader = new JSONDASH(this.source, referer);
        break;
      default:
        this.loader = new Loader(this.source, referer);
        break;
    }

    this.state = DownloadStates.FETCHING;

    // Attach event handlers
    this.loader.emitter.on("fetched", this.onFetched.bind(this));
    this.loader.emitter.on("started", this.onStarted.bind(this));
    this.loader.emitter.on("completed", this.onCompleted.bind(this));
    this.loader.emitter.on("error", this.onError.bind(this));
    this.loader.emitter.on("progress", this.onProgress.bind(this));
    this.loader.emitter.on("size", this.onSize.bind(this));
    this.loader.emitter.on("paused", this.onPaused.bind(this));
    this.loader.emitter.on("stopped", this.onStopped.bind(this));
  }

  /** Fetch download info (playlists, sizes). Never rejects: a failure puts the item into FAILED. */
  async start0(tabTitle?: string) {
    try {
      await this.loader.fetch(tabTitle);
    } catch (e: any) {
      Log(LogType.ERROR, "#" + this.id, "fetch of " + this.source + " failed: " + (e?.message ?? e));
      this.state = DownloadStates.FAILED;
    }
  }

  get state() {
    if (typeof this._state == "undefined") {
      this._state = DownloadStates.FETCHING;
    }
    return this._state;
  }

  set state(state) {
    this._state = state;
    this._signalSender("stateChanged", {
      downloadId: this.id,
      state: state,
    });
  }

  // Event handlers
  onFetched() {
    this.state = DownloadStates.IDLE;
    this.loader.fetched = true;
    this._signalSender("entryFetched", {
      downloadId: this.id,
      name: this.loader.fileName,
      size: this.loader.progressMode == 0 ? this.loader.progress.totalBytes : this.loader.progress.segmentsStatus.length,
      progressMode: this.loader.progressMode,
      qualities: this.loader.getVideoStreamNames(),
      audioQualities: this.loader.getAudioStreamNames(),
      subtitles: this.loader.getSubtitleNames(),
      selected: { video: this.loader.videoTrackSelected, audio: this.loader.audioTrackSelected, subtitle: this.loader.subtitleSelected }
    });
  }
  onStarted() {
    this.state = DownloadStates.STARTED;
  }
  onCompleted() {
    this.state = DownloadStates.COMPLETED;
    this._signalSender("downloadCompleted", {
      downloadId: this.id,
      filename: this.loader.fileName,
    });
  }
  onError() {
    this.state = DownloadStates.FAILED;
    this._signalSender("downloadFailed", {
      downloadId: this.id,
    });
  }
  onProgress(progress: any) {
    this._signalSender("progressChanged", {
      downloadId: this.id,
      progress: progress,
    });
  }
  onSize(sizeMeta: any) {
    this._signalSender("sizeChanged", {
      downloadId: this.id,
      size: sizeMeta.size,
      progressMode: sizeMeta.progressMode
    });
  }
  onPaused() {
    this.state = DownloadStates.PAUSED;
  }
  onStopped() {
    this.state = DownloadStates.STOPPED;
  }

  startDownload() {
    let state = this.state;

    // Set state to initializing
    this.state = DownloadStates.INITIALIZING;

    // Resume or start download depending on state
    if (state == DownloadStates.PAUSED) {
      // Resume download
      this.loader.resume();
    } else {
      // Start download
      this.loader.start();
    }
  }

  pauseDownload() {
    this.loader.pause();
  }

  stopDownload() {
    this.loader.stop();
  }

  serialize() {
    let serializedObject = {
      id: this.id,
      type: this.type,
      url: this.source,
      fileName: this.loader.fileName,
      progress: this.loader.progress,
      progressMode: this.loader.progressMode,
      state: this.state,
      tabId: this.tabId,
      via: this.via,
      drm: this.drmPage || this.loader.getVideoStreamNames().some((n: string) => n.includes("[DRM]")),
      fetched: this.loader.fetched,
      qualities: { video: this.loader.getVideoStreamNames(), audio: this.loader.getAudioStreamNames(), subtitles: this.loader.getSubtitleNames() },
      selected: { video: this.loader.videoTrackSelected, audio: this.loader.audioTrackSelected, subtitle: this.loader.subtitleSelected }
    };
    return serializedObject;
  }

  destroy() {
    this.loader.discard();
  }
}

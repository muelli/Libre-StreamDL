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

import { Log, LogType, urlIncludesFile } from "../common";
import { Downloadable } from "../Downloadable";
import { FileTypes } from "../FileTypes";

// Global Variables
var Downloadables: Downloadable[] = [];

interface iReq {
  id: string,
  source: string,
  referer: string | undefined,
  tabId: number,
  fileType: FileTypes | null
}
const Requests = new Map<string, iReq>();
const Logs: string[] = [];
const EncStreamPatterns = [
  "abysscdn.com/?v="
];
const jsonDashUrlFilters: RegExp[] = [
  /^https?:\/\/(?:[^\/]+\.)?vimeocdn\.com\/.*\/v2\/playlist\/(?:[^\/]+\/)*playlist\.json(?:\?.*)?$/
]

// Global Functions
let addDownloadable = function (req: iReq) {
  // Skip is downloadable already exists or already part of a playlist
  if (!Downloadables.some(e => (e.source == req.source || e.loader.muxTracks.videoTracks.some(qualitySources => qualitySources.segments.some(s => s.url == req.source)) || e.loader.muxTracks.audioTracks.some(qualitySources => qualitySources.segments.some(s => s.url == req.source))))) {
    let id = Downloadables.length;
    Downloadables.push(new Downloadable(id, req.source, req.tabId, req.fileType!, req.referer, (signalType: string, signalData: any) => downloadableSignal({ type: signalType, data: signalData })));
    port?.postMessage({
      type: "entryAdded",
      data: {
        downloadId: id,
        entry: Downloadables[id].serialize()
      }
    });
    Log(LogType.SUCCESS, req.id, "LISTING", req.fileType !== FileTypes.VIDEO_M3U8_INLINE && req);
  }
  else {
    Log(LogType.TRACE, req.id, "SKIP");
  }
};
let removeDownloadable = function (id: number) {
  Downloadables[id].destroy();
  delete Downloadables[id];
};
let downloadableSignal = function (signal: { type: string; data: any; }) {
  port?.postMessage(signal);
};

var port: Browser.runtime.Port | null;

function detectFiletype(contentType: string | undefined, req: iReq) {
  if (!contentType)
    return null;

  if (contentType.includes("mpegurl")) {
    Log(LogType.SUCCESS, req.id, "DETECT: mpegurl");
    return FileTypes.VIDEO_M3U8_REMOTE
  }
  else if (urlIncludesFile(req.source, "m3u8")) {
    Log(LogType.SUCCESS, req.id, "DETECT: m3u8");
    return FileTypes.VIDEO_M3U8_REMOTE;
  }
  else if (contentType.startsWith("audio/")) {
    Log(LogType.SUCCESS, req.id, "DETECT: audio/");
    return FileTypes.AUDIO_FILE;
  }
  else if ((contentType.startsWith("video/") || contentType.startsWith("audio/")) && !contentType.includes("mp2t") && !/\.m4s(\?|$)/.test(req.source)) {
    Log(LogType.SUCCESS, req.id, "DETECT: video/");
    return FileTypes.VIDEO_FILE;
  }
  else if (contentType.includes("dash+xml")) {
    Log(LogType.SUCCESS, req.id, "DETECT: dash+xml");
    return FileTypes.VIDEO_DASH_XML;
  }
  else if (contentType.includes("vtt")) {
    Log(LogType.SUCCESS, req.id, "DETECT: vtt");
    return FileTypes.SUB_VTT;
  }
  else if (contentType.includes("subrip")) {
    Log(LogType.SUCCESS, req.id, "DETECT: subrip");
    return FileTypes.SUB_SUBS;
  }
  else if (contentType.includes("ttml")) {
    Log(LogType.SUCCESS, req.id, "DETECT: ttml");
    return FileTypes.SUB_TTML;
  }
  else if (EncStreamPatterns.some(e => req.source.includes(e))) {
    Log(LogType.SUCCESS, req.id, "DETECT: ENC1 in URL");
    return FileTypes.ENC1_SOURCE;
  }
  else if (EncStreamPatterns.some(e => (req.referer || "").includes(e))) {
    Log(LogType.SUCCESS, req.id, "DETECT: ENC1 in Referer");
    return FileTypes.ENC1_REF;
  }
  else if (contentType.includes("json")) {
    for (let r of jsonDashUrlFilters)
      if (req.source.match(r)) {
        Log(LogType.SUCCESS, req.id, "DETECT: dash+json");
        return FileTypes.VIDEO_DASH_JSON;
      }
  }

  Log(LogType.TRACE, req.id, "DETECT(" + contentType + "): None")

  return null;
}

export default defineBackground(() => {
  // Content script message listener
  browser.runtime.onMessage.addListener((signal: any) => {
    if (signal.type == "content-m3u8") {

      browser.tabs.query({
        active: true, currentWindow: true
      }).then(tabs => {
        let req: iReq = {
          id: "#M3U8" + Date.now(),
          fileType: FileTypes.VIDEO_M3U8_INLINE,
          referer: "",
          tabId: tabs[0].id || -1,
          source: signal.data
        }
        Log(LogType.SUCCESS, req.id, "LISTING");
        addDownloadable(req);
      });
    }
  })

  // Message handlers (Start listening for signals in start)
  browser.runtime.onConnect.addListener(p => {
    // Enable messaging
    port = p;

    // Add all downloadables
    Downloadables.forEach((e) => port?.postMessage({
      type: "entryAdded",
      data: {
        downloadId: e.id,
        entry: e.serialize()
      },
    }));

    // API control
    port.onMessage.addListener(signal => {
      switch (signal.type) {
        case "start":
          Downloadables[signal.data.downloadId].startDownload();
          break;
        case "pause":
          Downloadables[signal.data.downloadId].pauseDownload();
          break;
        case "stop":
          Downloadables[signal.data.downloadId].stopDownload();
          break;
        case "remove":
          removeDownloadable(signal.data.downloadId);
          break;
        case "rename":
          Downloadables[signal.data.downloadId].loader.fileName =
            signal.data.fileName;
          break;
        case "qualitySelect":
          Downloadables[signal.data.downloadId].loader.videoTrackSelected = Number(signal.data.videoTrack);
          Downloadables[signal.data.downloadId].loader.audioTrackSelected = Number(signal.data.audioTrack);
          Downloadables[signal.data.downloadId].loader.updateSize();
          break;
        case "sendLogs":
          port?.postMessage({
            type: "logs",
            data: Logs
          })
          break;
      }
    });

    port.onDisconnect.addListener(() => port = null);
  });

  // Start listening for new streams
  const filters: Browser.webRequest.RequestFilter = { urls: ["<all_urls>"], types: ["xmlhttprequest", "media", "main_frame"] };

  browser.webRequest.onBeforeSendHeaders.addListener((details) => {
    let referer = details.requestHeaders?.find(r => r.name.toLowerCase() === "referer")?.value;
    Requests.set(details.requestId, {
      id: details.requestId,
      source: details.url,
      referer: referer,
      tabId: details.tabId,
      fileType: null
    });

    Log(LogType.TRACE, details.requestId, "TRACK(" + referer + "): " + details.url);

    return {
      requestHeaders: details.requestHeaders
    }
  }, filters, ['requestHeaders'])

  browser.webRequest.onHeadersReceived.addListener((details) => {
    if (!Requests.has(details.requestId))
      return details;

    let req = Requests.get(details.requestId);
    if (!req)
      return details;

    // Content Type
    let contentType = details.responseHeaders?.find(
      h => h.name.toLowerCase() === "content-type"
    )?.value;
    let fileType = detectFiletype(contentType?.toLowerCase(), req);

    const len = details.responseHeaders?.find(
      h => h.name.toLowerCase() === "content-length"
    );

    // Add
    if (fileType !== null) {
      Log(LogType.TRACE, details.requestId, "SET(" + contentType + "|" + len?.value + "): " + FileTypes[fileType]);
      req.fileType = fileType;
      if (fileType == FileTypes.ENC1_REF)
        req.source = req.referer!;
      addDownloadable(req);
    }


    Requests.delete(details.requestId);
    return details;
  }, filters, ["responseHeaders"]);
});
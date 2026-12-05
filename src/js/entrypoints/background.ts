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

import { FileTypes } from "../FileTypes";
import { Log, LogType } from "../common";
import { rules } from "../../siterules";
import type { DetectedReq } from "../engine/Engine";
// chrome.* is only used in Chromium builds (no @types/chrome here)
declare const chrome: any;
import type { EngineHost } from "../engine/hooks";
import { loadSettings } from "../settings";

/**
 * Background: detection of downloadable responses, the hub between popup and engine, and the few things only
 * a background context can do (downloads, declarativeNetRequest, tab titles).
 *
 * The download engine (src/js/engine) needs Workers and Blob URLs. Chromium service workers have neither, so
 * there it runs in an offscreen document (entrypoints/offscreen); Firefox's background page runs it directly.
 */

interface iReq {
  id: string,
  source: string,
  referer: string | undefined,
  tabId: number,
  fileType: FileTypes | null,
  /** network request type ("media", "xhr", "main_frame", ...), "dom" (content script), "inline", "api" */
  via?: string,
  size?: number
}

/** What the top frame of a tab told us about its page (content script). Cleared when the tab navigates. */
interface TabInfo { title?: string, ogTitle?: string }
const Tabs = new Map<number, TabInfo>();
/** URL (without fragment) of each tab's last main_frame request, and the URL the tab showed last (SPA navigation). */
const mainNav = new Map<number, string>();
const pageUrl = new Map<number, string>();
const noHash = (u: string) => u.split("#")[0];
const Requests = new Map<string, iReq>();
const Logs: string[] = ((globalThis as any).__streamdlLogs ??= []);   // shared with Log() in common.ts

function errStr(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}\n${e.stack ?? ""}` : String(e);
}

/** Open popups (and test pages showing popup.html): engine signals go to all of them. */
const ports = new Set<Browser.runtime.Port>();

function detectFiletype(contentType: string | undefined, req: iReq) {
  // no Content-Type (e.g. a 304 revalidation of a cached playlist): only URL rules can match
  contentType ??= "";

  for (const rule of rules) {
    const matchContentType: boolean = rule.match.content_type != undefined;
    const matchSources: boolean = rule.match.sources != undefined && rule.match.sources.length > 0;
    const matchReferers: boolean = rule.match.referers != undefined && rule.match.referers.length > 0;

    // Match content type
    if (!matchContentType || (contentType && new RegExp(rule.match.content_type!.source, "i").test(contentType)))
      // Match sources
      if (!matchSources || rule.match.sources?.some(s => new RegExp(s.source, "i").test(req.source)))
        // Match referers
        if (!matchReferers || rule.match.referers?.some(s => new RegExp(s.source, "i").test(req.referer as string))) {
          Log(LogType.SUCCESS, req.id, "DETECT: " + contentType);
          return rule.loader as FileTypes;
        }
  }

  Log(LogType.TRACE, req.id, "DETECT(" + contentType + "): None")

  return null;
}

// ---- engine access -------------------------------------------------------------------------------------------

let engineCall: (cmd: any) => Promise<any>;

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
  if (existing.length > 0)
    return;
  await (creatingOffscreen ??= chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["WORKERS", "BLOBS"],
    justification: "Download stream segments in worker threads and assemble the result as a Blob."
  }).finally(() => { creatingOffscreen = undefined; }));
}
let creatingOffscreen: Promise<void> | undefined;

// ---- host services (what the engine asks of the background) --------------------------------------------------

let nextRuleId = 1;
const refererRules = new Map<string, number>();   // host -> DNR rule id

async function setReferer(urls: string[], referer: string | undefined) {
  if (!referer || !import.meta.env.CHROME)
    return;
  let origin: string;
  try { origin = new URL(referer).origin; } catch { return; }
  const hosts: string[] = [...new Set(urls.map(u => { try { return new URL(u).hostname; } catch { return ""; } }).filter(Boolean))];
  const add: any[] = [];
  const remove: number[] = [];
  for (const host of hosts) {
    const old = refererRules.get(host);
    if (old !== undefined)
      remove.push(old);
    const id = nextRuleId++;
    refererRules.set(host, id);
    add.push({
      id, priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          { header: "referer", operation: "set", value: referer },
          { header: "origin", operation: "set", value: origin }
        ]
      },
      condition: {
        requestDomains: [host],
        tabIds: [-1],   // requests of the extension itself, not of pages
        resourceTypes: ["xmlhttprequest", "other"]
      }
    });
  }
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: remove, addRules: add });
  Log(LogType.TRACE, "#SW", "Referer rule for " + hosts.join(",") + " -> " + referer);
}

async function saveBlob(url: string, filename: string): Promise<number | undefined> {
  const settings = await loadSettings();
  const path = settings.subfolder ? settings.subfolder + "/" + filename : filename;
  let downloadId: number;
  try {
    downloadId = await browser.downloads.download({ url, filename: path, conflictAction: "uniquify", ...(settings.saveAs && { saveAs: true }) });
  } catch (e: any) {
    // the save dialog was closed without saving (Firefox rejects; Chromium reports an interrupted download)
    throw new Error(/cancel/i.test(String(e?.message ?? e)) ? "not saved: the save dialog was cancelled" : "the browser refused the download: " + (e?.message ?? e));
  }
  if (downloadId === undefined)
    throw new Error("the browser refused the download: " + ((globalThis as any).chrome?.runtime?.lastError?.message ?? "no download id"));
  Log(LogType.TRACE, "#SW", "downloads.download -> " + downloadId + " as " + path);
  await new Promise<void>((resolve, reject) => {
    const listener = (delta: any) => {
      if (delta.id !== downloadId || !delta.state)
        return;
      if (delta.state.current === "complete") {
        browser.downloads.onChanged.removeListener(listener);
        resolve();
      } else if (delta.state.current === "interrupted") {
        browser.downloads.onChanged.removeListener(listener);
        const why = delta.error?.current ?? "";
        reject(new Error(why === "USER_CANCELED" ? "not saved: the save dialog or the download was cancelled" : "the browser could not write the file: " + why));
      }
    };
    browser.downloads.onChanged.addListener(listener);
    // It may have finished before the listener was attached
    browser.downloads.search({ id: downloadId }).then(([d]: any[]) => d?.state === "complete" && listener({ id: downloadId, state: { current: "complete" } } as any));
  });
  return downloadId;
}

async function getSettings() {
  return loadSettings();
}

// ---- badge: number of items of a tab ----------------------------------------------------------------------------

const badgeTimers = new Map<number, ReturnType<typeof setTimeout>>();
function refreshBadge(tabId: number) {
  if (!(tabId >= 0) || badgeTimers.has(tabId))
    return;
  badgeTimers.set(tabId, setTimeout(async () => {
    badgeTimers.delete(tabId);
    try {
      const n = ((await engineCall({ op: "list" })) as any[]).filter(i => i.tabId === tabId).length;
      const action = (browser as any).action ?? (browser as any).browserAction;
      await action.setBadgeText({ tabId, text: n > 0 ? String(n) : "" });
      await action.setBadgeBackgroundColor?.({ tabId, color: "#3273dc" });
    } catch { /* tab gone */ }
  }, 100));
}

/** Engine signals: to the popup, and badge updates. */
function onEngineSignal(signal: any) {
  for (const p of ports)
    try { p.postMessage(signal); } catch { ports.delete(p); }
  if (signal?.type === "entryAdded")
    refreshBadge(signal.data?.entry?.tabId);
  else if (signal?.type === "entryRemoved")
    refreshBadge(signal.data?.tabId);
}

/** Same-context host for Firefox, where the engine lives in this page. */
const localHost: EngineHost = {
  emit: onEngineSignal,
  saveBlob, setReferer, getSettings
};

// ---- page-side detection (content script) -------------------------------------------------------------------------

const AUDIO_EXT = /\.(mp3|m4a|aac|oga|ogg|opus|flac|wav|weba)$/i;
const VIDEO_EXT = /\.(mp4|m4v|webm|mkv|mov|ogv)$/i;
const SEGMENT_EXT = /\.(ts|m4s|cmf[va]|m4f)$/i;

/** Type of a media element URL the page showed us. */
function typeOfElementUrl(url: string, tag: string): FileTypes | null {
  let path: string;
  try { path = new URL(url).pathname; } catch { return null; }
  if (/\.m3u8$/i.test(path)) return FileTypes.VIDEO_M3U8_REMOTE;
  if (/\.mpd$/i.test(path)) return FileTypes.VIDEO_DASH_XML;
  if (SEGMENT_EXT.test(path)) return null;
  if (AUDIO_EXT.test(path)) return FileTypes.AUDIO_FILE;
  if (VIDEO_EXT.test(path)) return FileTypes.VIDEO_FILE;
  return tag === "audio" ? FileTypes.AUDIO_FILE : FileTypes.VIDEO_FILE;   // no telling extension: what the element plays
}

let domSeq = 0;
function onContent(m: any, sender: any) {
  const tabId: number = sender?.tab?.id ?? -1;
  if (tabId < 0)
    return;
  const top = sender.frameId === 0;
  if (top && (m.title !== undefined || m.ogTitle !== undefined))
    Tabs.set(tabId, { title: m.title || undefined, ogTitle: m.ogTitle || undefined });
  if (m.mse)
    engineCall({ op: "mse", tabId }).catch(e => Log(LogType.ERROR, "#SW", "mse failed: " + errStr(e)));
  if (m.drm)
    engineCall({ op: "drm", tabId }).catch(e => Log(LogType.ERROR, "#SW", "drm failed: " + errStr(e)));
  for (const it of (m.media ?? []) as { url: string, tag: string }[]) {
    if (!/^https?:/i.test(it.url))
      continue;
    const fileType = typeOfElementUrl(it.url, it.tag);
    if (fileType === null)
      continue;
    const req: iReq = { id: "#DOM" + (++domSeq), source: it.url, referer: sender.url, tabId, fileType, via: "dom" };
    Log(LogType.TRACE, req.id, "DOM(" + it.tag + (top ? "" : ", frame " + sender.frameId) + "): " + it.url);
    enqueue(req);
  }
}

/** Total size of a response: Content-Range's total for partial responses, else Content-Length. */
function responseSize(details: any): number | undefined {
  const h = (n: string) => details.responseHeaders?.find((x: any) => x.name.toLowerCase() === n)?.value;
  const range = h("content-range")?.match(/\/(\d+)\s*$/);
  if (range)
    return Number(range[1]);
  const len = h("content-length");
  if (details.statusCode === 200 && len !== undefined && /^\d+$/.test(len.trim()))
    return Number(len);
  return undefined;
}

// ---- detection ------------------------------------------------------------------------------------------------

async function forward(req: DetectedReq) {
  await engineCall({ op: "detected", req });
}
let forwardChain: Promise<unknown> = Promise.resolve();
function enqueue(req: iReq) {
  forwardChain = forwardChain.then(async () => {
    let tabTitle: string | undefined;
    let referer = req.referer;
    if (req.tabId >= 0) {
      try {
        const tab = await browser.tabs.get(req.tabId);
        // og:title is usually the video's own name; the tab title often carries the site name too
        tabTitle = Tabs.get(req.tabId)?.ogTitle || tab.title;
        referer ||= tab.url;   // no Referer on the request: the page it came from
      } catch { }
    }
    await forward({ id: req.id, source: req.source, referer, tabId: req.tabId, tabTitle, fileType: req.fileType!, via: req.via, size: req.size });
  }).catch(e => Log(LogType.ERROR, req.id, "forwarding to the engine failed: " + errStr(e)));
  return forwardChain;
}

export default defineBackground(() => {
  // Surface errors that would otherwise disappear inside the worker
  (self as any).addEventListener("error", (e: any) => Log(LogType.ERROR, "#SW", "uncaught: " + e.message + " @" + e.filename + ":" + e.lineno));
  (self as any).addEventListener("unhandledrejection", (e: any) => Log(LogType.ERROR, "#SW", "unhandled rejection: " + errStr(e.reason)));
  Log(LogType.TRACE, "#SW", "background started");

  if (import.meta.env.CHROME) {
    engineCall = async (cmd: any) => {
      await ensureOffscreen();
      const r = await chrome.runtime.sendMessage({ target: "engine", cmd });
      if (!r?.ok)
        throw new Error(r?.error ?? "no answer from the engine");
      return r.result;
    };
  } else {
    const ready = import("../engine/Engine").then(m => new m.Engine(localHost));
    engineCall = async (cmd: any) => (await ready).handle(cmd);
  }

  browser.runtime.onMessage.addListener((signal: any, _sender: any, sendResponse: (r?: any) => void) => {
    // Content script: an inline playlist in the page
    if (signal.type == "content-m3u8") {
      const req: iReq = { id: "#M3U8" + Date.now(), fileType: FileTypes.VIDEO_M3U8_INLINE, referer: _sender?.url ?? "", tabId: _sender?.tab?.id ?? -1, source: signal.data, via: "inline" };
      Log(LogType.SUCCESS, req.id, "LISTING (inline)");
      enqueue(req);
      return;
    }
    // Content script: media elements, MediaSource/EME use, page title
    if (signal.type == "content-media") {
      onContent(signal, _sender);
      return;
    }
    // From the offscreen engine
    if (signal.target !== "sw")
      return;
    if (signal.signal) {
      onEngineSignal(signal.signal);
      return;
    }
    const run = signal.host === "saveBlob" ? saveBlob(signal.url, signal.filename)
      : signal.host === "setReferer" ? setReferer(signal.urls, signal.referer)
      : signal.host === "getSettings" ? getSettings()
      : Promise.reject(new Error("unknown host call"));
    run.then(result => sendResponse({ ok: true, result }), e => { Log(LogType.ERROR, "#SW", "host call failed: " + errStr(e)); sendResponse({ ok: false, error: errStr(e) }); });
    return true;
  });

  // Popup: a port; its commands go to the engine
  browser.runtime.onConnect.addListener(port => {
    ports.add(port);
    // the whole list for this popup; later changes arrive as signals
    engineCall({ op: "list" }).then(entries => { try { port.postMessage({ type: "list", data: entries }); } catch { } })
      .catch(e => Log(LogType.ERROR, "#SW", "list failed: " + errStr(e)));

    port.onMessage.addListener(signal => {
      const id = signal.data?.downloadId;
      let cmd: any;
      switch (signal.type) {
        case "start": case "pause": case "stop": case "remove": case "cancel":
          cmd = { op: signal.type, id }; break;
        case "rename":
          cmd = { op: "rename", id, fileName: signal.data.fileName }; break;
        case "qualitySelect":
          cmd = { op: "select", id, video: signal.data.videoTrack, audio: signal.data.audioTrack, subtitle: signal.data.subtitle }; break;
        case "sendLogs":
          Promise.all([engineCall({ op: "logs", n: 5000 }).catch(() => []), Promise.resolve(Logs)])
            .then(([e, sw]) => port.postMessage({ type: "logs", data: [...sw, ...e].sort() }));
          return;
        default: return;
      }
      engineCall(cmd).catch(e => Log(LogType.ERROR, "#SW", signal.type + " failed: " + errStr(e)));
    });

    port.onDisconnect.addListener(() => ports.delete(port));
  });

  // Start listening for new streams
  const filters: Browser.webRequest.RequestFilter = { urls: ["<all_urls>"], types: ["xmlhttprequest", "media", "main_frame"] };

  // Tracked from onBeforeRequest: responses from the HTTP cache skip onBeforeSendHeaders (Firefox), and would be missed.
  browser.webRequest.onBeforeRequest.addListener((details): undefined => {
    // Our own requests (playlists, segments) are not downloads (Chromium: initiator; Firefox: originUrl)
    const origin = (details as any).initiator ?? (details as any).originUrl ?? "";
    if (details.tabId < 0 && origin.startsWith(location.origin))
      return;
    // A new page in the tab: its list starts empty
    if (details.type === "main_frame" && details.tabId >= 0)
      mainNav.set(details.tabId, noHash(details.url));   // also after redirects (new onBeforeRequest per hop)
    if (details.type === "main_frame" && details.tabId >= 0 && !Requests.has(details.requestId)) {
      Tabs.delete(details.tabId);
      const tabId = details.tabId;
      forwardChain = forwardChain.then(() => engineCall({ op: "clearTab", tabId })).catch(e => Log(LogType.ERROR, "#SW", "clearTab failed: " + errStr(e)));
    }
    Requests.set(details.requestId, {
      id: details.requestId,
      source: details.url,
      referer: undefined,
      tabId: details.tabId,
      fileType: null,
      via: details.type === "xmlhttprequest" ? "xhr" : details.type
    });
  }, filters);

  browser.webRequest.onBeforeSendHeaders.addListener((details) => {
    const req = Requests.get(details.requestId);
    if (req) {
      req.referer = details.requestHeaders?.find(r => r.name.toLowerCase() === "referer")?.value;
      req.source = details.url;   // after a redirect
      Log(LogType.TRACE, details.requestId, "TRACK(" + req.referer + "): " + details.url);
    }
    return { requestHeaders: details.requestHeaders };
  }, filters, import.meta.env.CHROME ? ['requestHeaders', 'extraHeaders'] : ['requestHeaders'])   // Chromium hides Referer without extraHeaders

  const onResponse = (details: any) => {
    try {
      const req = Requests.get(details.requestId);
      if (!req)
        return;
      Requests.delete(details.requestId);
      req.source = details.url;

      const contentType = details.responseHeaders?.find((h: any) => h.name.toLowerCase() === "content-type")?.value;
      const fileType = detectFiletype(contentType?.toLowerCase(), req);
      const len = details.responseHeaders?.find((h: any) => h.name.toLowerCase() === "content-length");

      if (fileType !== null) {
        Log(LogType.TRACE, details.requestId, "SET(" + contentType + "|" + len?.value + (details.fromCache ? "|cache" : "") + "): " + FileTypes[fileType]);
        req.fileType = fileType;
        req.size = responseSize(details);
        if (fileType == FileTypes.ENC1_REF)
          req.source = req.referer!;
        enqueue(req);
      }
    } catch (e) {
      Log(LogType.ERROR, details.requestId, "onHeadersReceived threw: " + errStr(e));
    }
  };
  browser.webRequest.onHeadersReceived.addListener((details) => { onResponse(details); return {}; }, filters, ["responseHeaders"]);
  // cache hits may only show up here; whichever event comes first handles the request
  browser.webRequest.onResponseStarted.addListener(onResponse, filters, ["responseHeaders"]);
  browser.webRequest.onErrorOccurred.addListener((details) => { Requests.delete(details.requestId); }, filters);

  browser.tabs.onRemoved.addListener((tabId: number) => { Tabs.delete(tabId); mainNav.delete(tabId); pageUrl.delete(tabId); });

  // Single-page apps change the URL with history.pushState: no request, but a new "page" with new media. tabs.onUpdated
  // reports the URL change (the "tabs" permission is there already; no webNavigation needed). A change that a
  // main_frame request explains is an ordinary navigation (handled above); one in the fragment only is not a new page.
  browser.tabs.onUpdated.addListener((tabId: number, info: any) => {
    if (!info.url)
      return;
    const url = noHash(info.url);
    const last = pageUrl.get(tabId);
    pageUrl.set(tabId, url);
    if (last === undefined || last === url || mainNav.get(tabId) === url)
      return;
    Log(LogType.TRACE, "#SW", "SPA navigation in tab " + tabId + ": " + last + " -> " + url);
    mainNav.set(tabId, url);
    forwardChain = forwardChain.then(() => engineCall({ op: "clearTab", tabId })).catch(e => Log(LogType.ERROR, "#SW", "clearTab failed: " + errStr(e)));
  });

  // Control surface for tests and tooling (Playwright worker.evaluate, CDP Runtime.evaluate on the worker):
  //   await worker.evaluate(() => globalThis.__streamdl.list())
  // Everything is async now: the state lives in the engine, which may be in another document.
  (globalThis as any).__streamdl = {
    api: 2,
    /** Trace lines of this worker and of the engine, merged by time. */
    logs: async (n = 200) => [...new Set([...Logs, ...(await engineCall({ op: "logs", n: 5000 }).catch(() => []))])].sort().slice(-n),   // one Set: in Firefox the engine shares this page and its log
    clearLogs: async () => { Logs.length = 0; await engineCall({ op: "clearLogs" }); },
    /** Scratch directories (OPFS) the engine still holds; empty when no download is in progress. */
    scratch: () => engineCall({ op: "scratch" }),
    /** Everything detected so far, as the popup sees it. */
    list: () => engineCall({ op: "list" }),
    get: (id: number) => engineCall({ op: "get", id }),
    /** Requests seen but not yet answered (diagnostics). */
    pending: () => [...Requests.values()].map(r => ({ ...r })),
    /** Push a response through the real detection and listing path, as if the browser had seen it. */
    detect: async (url: string, contentType: string, tabId = -1, referer = "") => {
      const req: iReq = { id: "#API" + Date.now(), source: url, referer, tabId, fileType: null };
      const fileType = detectFiletype(contentType.toLowerCase(), req);
      if (fileType === null)
        return { detected: false };
      req.fileType = fileType;
      await enqueue(req);
      return { detected: true, fileType: FileTypes[fileType] };
    },
    start: (id: number) => engineCall({ op: "start", id }),
    pause: (id: number) => engineCall({ op: "pause", id }),
    stop: (id: number) => engineCall({ op: "stop", id }),
    /** Abort a download and delete what it wrote (back to IDLE); resolves when the scratch files are gone. */
    cancel: (id: number) => engineCall({ op: "cancel", id }),
    /** Settings as the engine sees them (storage.local with defaults). */
    settings: () => loadSettings(),
    remove: (id: number) => engineCall({ op: "remove", id }),
    rename: (id: number, fileName: string) => engineCall({ op: "rename", id, fileName }),
    /** `subtitle`: index into qualities.subtitles, -1 for none, omitted to keep the current choice. */
    select: (id: number, video: number, audio: number, subtitle?: number) => engineCall({ op: "select", id, video, audio, subtitle }),
    /** Resolve once item `id` reaches the named state (e.g. "IDLE", "COMPLETED", "FAILED"), or reject on timeout. */
    waitFor: (id: number, state: string, timeoutMs = 30000) => engineCall({ op: "waitFor", id, state, timeoutMs }),
    /** Per-tab page state: titles from the content script, MediaSource/EME tabs from the engine. */
    tabs: async () => ({ info: Object.fromEntries(Tabs), ...(await engineCall({ op: "tabs" })) }),
    /** Badge text of a tab (number of its items, "" for none). */
    badge: (tabId: number) => ((browser as any).action ?? (browser as any).browserAction).getBadgeText({ tabId }),
    /** Id of the first tab whose URL contains `part` (tests). */
    tabIdOf: async (part: string) => (await browser.tabs.query({})).find(t => t.url?.includes(part))?.id ?? -1,
    /** Files the browser downloaded (chrome.downloads), for tests. */
    downloads: () => browser.downloads.search({}),
  };
});

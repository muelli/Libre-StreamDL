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

// Chromium only: the download engine runs here because MV3 service workers cannot create Workers or Blob URLs.
// Only chrome.runtime exists in an offscreen document, so everything else is asked of the background.

declare const chrome: any;
import { Engine } from "../../engine/Engine";
import { Log, LogType } from "../../common";

const toBackground = (m: any) => chrome.runtime.sendMessage({ target: "sw", ...m });

async function hostCall(m: any) {
  const r = await toBackground(m);
  if (!r?.ok)
    throw new Error(r?.error ?? "background did not answer");
  return r.result;
}

const engine = new Engine({
  emit: (signal) => { toBackground({ signal }).catch(() => { /* popup closed: nobody listens */ }); },
  saveBlob: (url, filename) => hostCall({ host: "saveBlob", url, filename }),
  setReferer: (urls, referer) => hostCall({ host: "setReferer", urls, referer }),
  getSettings: () => hostCall({ host: "getSettings" })
});

self.addEventListener("error", (e: any) => Log(LogType.ERROR, "#ENGINE", "uncaught: " + e.message + " @" + e.filename + ":" + e.lineno));
self.addEventListener("unhandledrejection", (e: any) => Log(LogType.ERROR, "#ENGINE", "unhandled rejection: " + (e.reason?.stack ?? e.reason)));

chrome.runtime.onMessage.addListener((msg: any, _sender: any, sendResponse: (r: any) => void) => {
  if (msg?.target !== "engine")
    return;
  engine.handle(msg.cmd).then(
    result => sendResponse({ ok: true, result }),
    e => { Log(LogType.ERROR, "#ENGINE", msg.cmd?.op + " failed: " + (e?.stack ?? e)); sendResponse({ ok: false, error: String(e?.message ?? e) }); }
  );
  return true;
});

Log(LogType.TRACE, "#ENGINE", "offscreen engine started");

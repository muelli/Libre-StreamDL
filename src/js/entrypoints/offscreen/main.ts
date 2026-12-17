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
 * under the GNU AGPL v3. Segmentum as a whole is distributed under the GNU Affero
 * General Public License, version 3 or later (see COPYING). The upstream parts of
 * this file remain available under the GNU GPL, version 3 or later (see
 * LICENSES/GPL-3.0-or-later.txt).
 *
 * @format
 */

// Chromium only. MV3 service workers cannot create Workers or Blob URLs, so the engine runs here.
// An offscreen document has only chrome.runtime, so the background does all other calls.

declare const chrome: any;
import { Engine } from "../../engine/Engine";
import { Log, LogType } from "../../common";

const toBackground = (m: any) => chrome.runtime.sendMessage({ target: "sw", ...m });

/** The service worker stopped before it answered. A new worker starts with the next message. */
const workerGone = (e: any) => /message channel closed|message port closed|Receiving end does not exist/i.test(String(e?.message ?? e));

async function hostCall(m: any) {
  // Each host call can run again: saveBlob finds its earlier download (background.ts).
  for (let attempt = 1; ; attempt++) {
    let r: any;
    try {
      r = await toBackground(m);
    } catch (e) {
      if (attempt >= 3 || !workerGone(e))
        throw e;
      Log(LogType.WARN, "#ENGINE", m.host + ": the service worker stopped, call " + (attempt + 1));
      continue;
    }
    if (!r?.ok)
      throw new Error(r?.error ?? "background did not answer");
    return r.result;
  }
}

const engine = new Engine({
  emit: (signal) => { toBackground({ signal }).catch(() => { /* popup closed: nobody listens */ }); },
  saveBlob: (url, filename) => hostCall({ host: "saveBlob", url, filename }),
  setReferer: (urls, referer) => hostCall({ host: "setReferer", urls, referer }),
  getSettings: () => hostCall({ host: "getSettings" }),
  saveActive: (list) => hostCall({ host: "saveActive", list }),
  loadActive: () => hostCall({ host: "loadActive" }),
  addHistory: (entry) => hostCall({ host: "addHistory", entry })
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

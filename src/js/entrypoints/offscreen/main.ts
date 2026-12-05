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

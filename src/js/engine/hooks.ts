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

/**
 * What the download engine needs from its surroundings.
 *
 * Chromium (MV3): the engine runs in an offscreen document, where Workers and Blob URLs exist but only
 * chrome.runtime is available; everything else goes through the service worker (see background.ts).
 * Firefox: the engine runs in the background page and these calls are plain function calls.
 */
import { DEFAULTS, type Settings } from "../settings";

export interface EngineHost {
  /** Signal for the popup (entryAdded, stateChanged, ...). */
  emit(signal: { type: string; data: any }): void;
  /** Hand a finished Blob URL to the browser's download manager; resolves with the browser's download id when the file is saved. */
  saveBlob(url: string, filename: string): Promise<number | undefined>;
  /** Make requests the extension itself sends to these URLs carry this Referer/Origin. */
  setReferer(urls: string[], referer: string | undefined): Promise<void>;
  getSettings(): Promise<Settings>;
}

export const hooks: { host: EngineHost } = {
  host: {
    emit() { },
    async saveBlob() { throw new Error("no engine host installed"); },
    async setReferer() { },
    async getSettings() { return { ...DEFAULTS }; }
  }
};

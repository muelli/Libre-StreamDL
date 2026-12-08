/**
 * Copyright (C) 2026 Tobias Mueller
 *
 * This file is part of StreamDL.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * StreamDL is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * StreamDL is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
 */

// Download history and the list of running downloads, in browser.storage.local.
// The history must survive a browser restart. The running list lets a new engine show downloads that it lost.
// Only the background writes these keys. The popup reads them and sends changes to the background.

import { FileTypes } from "./FileTypes";

/** One finished, failed or cancelled download. */
export interface HistoryEntry {
  id: string;
  /** Page title, else the file name. */
  title: string;
  url: string;
  /** Page of the media (the Referer). */
  page: string;
  /** Time of the end, in ms since 1970. */
  date: number;
  size: number | null;
  fileName: string;
  /** All saved files when there are two (video and audio kept separate). The first one has `downloadId`. */
  fileNames?: string[];
  state: "completed" | "failed" | "cancelled";
  error: string;
  /** Id in the browser download manager, for "Open" and "Show file". */
  downloadId?: number;
  type: FileTypes;
  selected?: { video: number, audio: number, subtitle: number, format?: string, audioOnly?: boolean, separate?: boolean };
}

/** A download that ran when the engine saved its state. */
export interface ActiveRecord {
  source: string;
  type: FileTypes;
  referer: string;
  tabId: number;
  tabTitle?: string;
  fileName: string;
  selected: { video: number, audio: number, subtitle: number, format?: string, audioOnly?: boolean, separate?: boolean };
  via: string;
  /** State name at the save. "INTERRUPTED" for an item that an earlier engine recovered. */
  state: string;
}

export const HISTORY_KEY = "history";
export const ACTIVE_KEY = "activeDownloads";
/** More entries are not useful in a popup. The oldest ones go first. */
export const HISTORY_MAX = 200;

// One write at a time. Two read-modify-write calls must not lose an entry.
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(f: () => Promise<T>): Promise<T> {
  const run = chain.then(f);
  chain = run.catch(() => { });
  return run;
}

export async function loadHistory(): Promise<HistoryEntry[]> {
  const v = (await browser.storage.local.get(HISTORY_KEY))[HISTORY_KEY];
  return Array.isArray(v) ? v : [];
}

/** Adds an entry at the start. Newest first. */
export function addHistory(entry: HistoryEntry): Promise<void> {
  return serial(async () => {
    const list = [entry, ...(await loadHistory()).filter(e => e.id !== entry.id)].slice(0, HISTORY_MAX);
    await browser.storage.local.set({ [HISTORY_KEY]: list });
  });
}

export function removeHistory(id: string): Promise<void> {
  return serial(async () => {
    await browser.storage.local.set({ [HISTORY_KEY]: (await loadHistory()).filter(e => e.id !== id) });
  });
}

export function clearHistory(): Promise<void> {
  return serial(() => browser.storage.local.remove(HISTORY_KEY));
}

export async function loadActive(): Promise<ActiveRecord[]> {
  const v = (await browser.storage.local.get(ACTIVE_KEY))[ACTIVE_KEY];
  return Array.isArray(v) ? v : [];
}

export function saveActive(list: ActiveRecord[]): Promise<void> {
  return serial(() => browser.storage.local.set({ [ACTIVE_KEY]: list }));
}

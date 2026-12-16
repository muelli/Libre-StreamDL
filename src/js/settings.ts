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

// User settings from the options page, in browser.storage.local.

export interface Settings {
  /** Parallel segment fetches for each download. */
  threads: number;
  /** Maximum number of downloads at the same time. Other downloads wait in the queue. */
  maxDownloads: number;
  /** Media files smaller than this (bytes) do not show (tracking pixels, beacons). */
  minFileSize: number;
  /** Ask for the save location of each file (browser save dialog). */
  saveAs: boolean;
  /** Folder in the browser download folder. "" is the download folder itself. */
  subfolder: string;
  /** File name template, see fileNameFrom in filename.ts. */
  filenameTemplate: string;
  /** Also show media files that the page links to (<a href="....mp4">). */
  links: boolean;
  /** "auto" follows the system. Other values are "light" and "dark". */
  theme: "auto" | "light" | "dark";
  /** Keep a list of finished, failed and cancelled downloads (history.ts). */
  keepHistory: boolean;
  /** Container of remuxed streams. The popup can change it for each item (output.ts). */
  outputFormat: "mp4" | "mkv";
  /** Separate video and audio tracks: "merge" into one file, or keep them "separate" (two files). The popup can change it for each item. */
  avOutput: "merge" | "separate";
  /** Live streams: record from the start of the time-shift (DVR) window, not from the live edge. */
  liveFromStart: boolean;
  /** Click on the toolbar button: "popup" opens the list. "quick" downloads the only item of the tab, else opens the list. */
  toolbarClick: "popup" | "quick";
  /** Entries in the context menu of pages, media elements and links. */
  contextMenu: boolean;
  /** Thumbnails in the popup from pixels that the page already has (poster, video frame). Never a new request. */
  thumbnails: boolean;
  /** List pages: when a linked page shows no media in its text, load it in a background tab (only after a click). */
  listingTab: boolean;
  /** Scratch data of interrupted downloads: kept this many days, and at most this many MB (the oldest go first). */
  keepPartialDays: number;
  keepPartialMB: number;
}

export const DEFAULTS: Settings = {
  threads: 4,
  maxDownloads: 3,
  minFileSize: 64 * 1024,
  saveAs: false,
  subfolder: "",
  filenameTemplate: "{title}_{name}",
  links: true,
  theme: "auto",
  keepHistory: true,
  outputFormat: "mp4",
  avOutput: "merge",
  liveFromStart: false,
  toolbarClick: "popup",
  contextMenu: true,
  thumbnails: true,
  listingTab: true,
  keepPartialDays: 7,
  keepPartialMB: 2048
};

const clamp = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

/** Validates stored values. A missing or bad value gets the default. */
export function normalize(raw: Record<string, any>): Settings {
  return {
    threads: clamp(raw.threads, 1, 16, DEFAULTS.threads),
    maxDownloads: clamp(raw.maxDownloads, 1, 10, DEFAULTS.maxDownloads),
    minFileSize: clamp(raw.minFileSize, 0, 1 << 30, DEFAULTS.minFileSize),
    saveAs: raw.saveAs === undefined ? DEFAULTS.saveAs : !!raw.saveAs,
    subfolder: typeof raw.subfolder === "string" ? cleanFolder(raw.subfolder) : DEFAULTS.subfolder,
    filenameTemplate: typeof raw.filenameTemplate === "string" && raw.filenameTemplate.trim() ? raw.filenameTemplate.trim() : DEFAULTS.filenameTemplate,
    links: raw.links === undefined ? DEFAULTS.links : !!raw.links,
    theme: ["light", "dark"].includes(raw.theme) ? raw.theme : "auto",
    keepHistory: raw.keepHistory === undefined ? DEFAULTS.keepHistory : !!raw.keepHistory,
    outputFormat: raw.outputFormat === "mkv" ? "mkv" : "mp4",
    avOutput: raw.avOutput === "separate" ? "separate" : "merge",
    liveFromStart: !!raw.liveFromStart,
    toolbarClick: raw.toolbarClick === "quick" ? "quick" : "popup",
    contextMenu: raw.contextMenu === undefined ? DEFAULTS.contextMenu : !!raw.contextMenu,
    thumbnails: raw.thumbnails === undefined ? DEFAULTS.thumbnails : !!raw.thumbnails,
    listingTab: raw.listingTab === undefined ? DEFAULTS.listingTab : !!raw.listingTab,
    keepPartialDays: clamp(raw.keepPartialDays, 1, 365, DEFAULTS.keepPartialDays),
    keepPartialMB: clamp(raw.keepPartialMB, 0, 1 << 20, DEFAULTS.keepPartialMB)
  };
}

/** A relative folder that the downloads API accepts: no absolute path, no "..", no characters that file systems refuse. */
export function cleanFolder(folder: string): string {
  return folder.split(/[\\/]+/)
    .map(p => p.replace(/[<>:"|?*\x00-\x1F]/g, "_").trim().replace(/^\.+$/, "").replace(/[. ]+$/, ""))
    .filter(Boolean).join("/");
}

export async function loadSettings(): Promise<Settings> {
  // Only the setting keys. storage.local also has the history.
  return normalize(await browser.storage.local.get(Object.keys(DEFAULTS)));
}

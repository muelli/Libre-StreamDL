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

// User settings (options page), kept in browser.storage.local under these keys.

export interface Settings {
  /** Parallel segment fetches per download. */
  threads: number;
  /** Downloads running at the same time; more are queued. */
  maxDownloads: number;
  /** Media files below this many bytes are not listed (tracking pixels, beacons). */
  minFileSize: number;
  /** Ask where to save each file (browser save dialog). */
  saveAs: boolean;
  /** Folder inside the browser's download folder ("" = directly there). */
  subfolder: string;
  /** File name template, see Loader.fileNameFrom. */
  filenameTemplate: string;
  /** Also list media files linked from the page (<a href="....mp4">). */
  links: boolean;
  /** "auto" follows the system; "light"/"dark". */
  theme: "auto" | "light" | "dark";
}

export const DEFAULTS: Settings = {
  threads: 4,
  maxDownloads: 3,
  minFileSize: 64 * 1024,
  saveAs: false,
  subfolder: "",
  filenameTemplate: "{title}_{name}",
  links: true,
  theme: "auto"
};

const clamp = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};

/** Stored values, checked; missing or broken ones take the default. */
export function normalize(raw: Record<string, any>): Settings {
  return {
    threads: clamp(raw.threads, 1, 16, DEFAULTS.threads),
    maxDownloads: clamp(raw.maxDownloads, 1, 10, DEFAULTS.maxDownloads),
    minFileSize: clamp(raw.minFileSize, 0, 1 << 30, DEFAULTS.minFileSize),
    saveAs: raw.saveAs === undefined ? DEFAULTS.saveAs : !!raw.saveAs,
    subfolder: typeof raw.subfolder === "string" ? cleanFolder(raw.subfolder) : DEFAULTS.subfolder,
    filenameTemplate: typeof raw.filenameTemplate === "string" && raw.filenameTemplate.trim() ? raw.filenameTemplate.trim() : DEFAULTS.filenameTemplate,
    links: raw.links === undefined ? DEFAULTS.links : !!raw.links,
    theme: ["light", "dark"].includes(raw.theme) ? raw.theme : "auto"
  };
}

/** A relative folder the downloads API accepts: no absolute path, no "..", no characters file systems refuse. */
export function cleanFolder(folder: string): string {
  return folder.split(/[\\/]+/)
    .map(p => p.replace(/[<>:"|?*\x00-\x1F]/g, "_").trim().replace(/^\.+$/, "").replace(/[. ]+$/, ""))
    .filter(Boolean).join("/");
}

export async function loadSettings(): Promise<Settings> {
  return normalize(await browser.storage.local.get());
}

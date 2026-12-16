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

// The name of a video from the titles that a page has. Pure functions, used by the content script and the background.
// A title that is only the site name ("YouTube") is no name of a video. "(3) Title - YouTube" becomes "Title".

const SECOND_LEVEL = new Set(["co", "com", "org", "net", "gov", "edu", "ac"]);

/** Names of a site: og:site_name and the main label of the host ("www.youtube.com" gives "youtube"). */
export function siteNames(host: string, siteName?: string): string[] {
  const names: string[] = [];
  const h = host.toLowerCase().replace(/^www\./, "");
  if (siteName?.trim())
    names.push(siteName.trim());
  if (h && !/^[\d.]+$/.test(h) && !h.includes(":")) {
    const labels = h.split(".");
    if (labels.length >= 2) {
      const main = SECOND_LEVEL.has(labels[labels.length - 2]) && labels.length >= 3 ? labels[labels.length - 3] : labels[labels.length - 2];
      names.push(main, h);
    }
  }
  return names;
}

const SEPARATOR = "\\s*[-\\u2013\\u2014|\\u00b7:]\\s*";

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The title without a counter of unread items, and without the site name at its end or start. */
export function cleanTitle(title: string | null | undefined, names: string[]): string {
  let t = (title ?? "").replace(/\s+/g, " ").trim().replace(/^\(\d+\+?\)\s*/, "");
  for (const n of names) {
    const e = escape(n);
    const tail = new RegExp(`${SEPARATOR}${e}$`, "i"), head = new RegExp(`^${e}${SEPARATOR}`, "i");
    if (tail.test(t) && t.replace(tail, "").trim())
      t = t.replace(tail, "").trim();
    else if (head.test(t) && t.replace(head, "").trim())
      t = t.replace(head, "").trim();
  }
  return t;
}

/** Only the site name: no name of a video. */
export function isGeneric(title: string, names: string[]): boolean {
  const t = title.trim().toLowerCase();
  return !t || names.some(n => n.toLowerCase() === t);
}

/** The cleaned title, or "" when nothing is left that names a video. */
export function usableTitle(title: string | null | undefined, host: string, siteName?: string): string {
  const names = siteNames(host, siteName);
  const t = cleanTitle(title, names);
  return isGeneric(t, names) ? "" : t;
}

/**
 * The best title of a page. `candidates` are in the order of trust: [source, value]. `stale` has the values that the sources
 * had before the last navigation of a single-page app: a source that still has its old value did not update yet, so it is
 * skipped, unless no source changed (then the first usable one stands).
 */
export function bestTitle(candidates: [string, string][], stale: Map<string, string>, host: string, siteName?: string): string {
  const usable = candidates.map(([key, value]) => ({ key, value, title: usableTitle(value, host, siteName) })).filter(c => c.title);
  return (usable.find(c => stale.get(c.key) !== c.value) ?? usable[0])?.title ?? "";
}

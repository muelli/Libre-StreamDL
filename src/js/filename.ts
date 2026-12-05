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

import { safeFilename } from "./common";

/** File name template (settings: filenameTemplate). {title}: page title (og:title first), {name}: name from the
 * URL or playlist, {host}: the page's host, {date}: YYYY-MM-DD. The extension is added. */
export const DEFAULT_TEMPLATE = "{title}_{name}";

function cleanPart(s: string): string {
  return s.replace(/[<>:"/\\|?*\x00-\x1F]/g, "").replace(/\s+/g, "_").trim();
}

/** The file name for an item from the template; `current` is the loader's name from the URL (with extension). */
export function fileNameFrom(template: string, current: string, title: string | undefined, pageUrl: string): string {
  const ext = current.match(/\.([A-Za-z0-9]{1,5})$/)?.[1] ?? "";
  const name = ext ? current.slice(0, -ext.length - 1) : current;
  let host = "";
  try { host = new URL(pageUrl).hostname; } catch { }
  const d = new Date();
  const values: Record<string, string> = {
    title: cleanPart(title ?? ""), name: cleanPart(name), host: cleanPart(host),
    date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  };
  let base = template.replace(/\{(\w+)\}/g, (m, k) => k in values ? values[k] : m);
  // empty fields leave separators behind: "_name" -> "name"
  base = cleanPart(base).replace(/_{2,}/g, "_").replace(/^[_\-. ]+|[_\-. ]+$/g, "");
  if (!base)
    base = values.name || "video";
  return safeFilename(base + (ext ? "." + ext : ""));
}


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

import prettyBytes from "pretty-bytes";

// Global functions
export function sizeToString(size: number, progressMode: number) {
  return size > 0 ? (progressMode == 0 ? prettyBytes(Number(size)) : `${size} Segments`) : (size < 0 ? "Unknown" : "Empty")
}

/** A response that is not 2xx; the message is what the popup shows ("HTTP 404 Not Found"). */
export class HttpError extends Error {
  constructor(public status: number, statusText: string) {
    super(("HTTP " + status + " " + (statusText || "")).trim());
    this.name = "HttpError";
  }
}

/** Short text for an error, for the popup: the message without stack; network failures named as such. */
export function errorText(e: unknown): string {
  const any = e as any;
  const msg = String(any?.message ?? any ?? "unknown error").split("\n")[0];
  if (any?.name === "TypeError" && /fetch|NetworkError/i.test(msg))
    return "network error (" + msg + ")";
  return any?.name && any.name !== "Error" && any.name !== "HttpError" && !msg.startsWith(any.name) ? any.name + ": " + msg : msg;
}

export async function safeFetch(url: string, referer: string | undefined, options?: RequestInit) {
  try {
    const response = await fetch(url, {
      // Chromium refuses a cross-origin `referrer` here (TypeError: Failed to fetch); there the background
      // sets Referer/Origin with declarativeNetRequest instead (see EngineHost.setReferer).
      ...(import.meta.env.FIREFOX && referer && { referrer: referer }),
      ...{
        credentials: "include"
      }, ...options
    });
    if (response.ok == true) {
      return response;
    } else {
      throw new HttpError(response.status, response.statusText);
    }
  } catch (err: any) {
    if (err?.name === "AbortError")
      throw err;
    console.error("Fetch hard fail:", {
      url: url,
      error: (err as Error).message,
      type: (err as Error).name,
    });
    throw err;
  }
};

export async function safeFetchSize(url: string, referer: string | undefined) {
  const response = await safeFetch(url, referer, { method: "HEAD" });
  return response.headers.get("Content-Length");
};

export enum LogType {
  TRACE,
  SUCCESS,
  WARN,
  ERROR
};
// Trace log: always on (also in production builds) and kept in a ring buffer on the global object,
// so it can be read from outside the extension: Playwright `worker.evaluate("() => globalThis.__streamdlLogs")`
// or CDP Runtime.evaluate on the service worker target. See also globalThis.__streamdl (background.ts).
const LOG_MAX = 5000;

function shortJson(value: any): string {
  try {
    const s = JSON.stringify(value);
    return s.length > 300 ? s.slice(0, 300) + "..." : s;
  } catch {
    return String(value);
  }
}

export function Log(type: LogType, num: string, log: string, attach?: any) {
  if (log.includes("api/debug/client-logs"))
    return;

  const line = new Date().toISOString().slice(11, 23) + " - " + LogType[type] + " - " + num.toString() + " - " + log
    + (attach ? " " + shortJson(attach) : "");

  const g = globalThis as any;
  const buffer: string[] = (g.__streamdlLogs ??= []);
  buffer.push(line);
  if (buffer.length > LOG_MAX)
    buffer.splice(0, buffer.length - LOG_MAX);

  console.log(line);
};

export function safeFilename(name: string, maxLength = 100): string {
  name = name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "_")
    .trim();

  if (name.length <= maxLength) {
    return name;
  }

  const keep = Math.floor((maxLength - 3) / 2);

  return `${name.slice(0, keep)}---${name.slice(-keep)}`;
};
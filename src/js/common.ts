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

import prettyBytes from "pretty-bytes";

// Global functions
export function sizeToString(size: number, progressMode: number) {
  return size > 0 ? (progressMode == 0 ? prettyBytes(Number(size)) : `${size} Segments`) : (size < 0 ? "Unknown" : "Empty")
}

export function urlToFileName(url: string) {
  return url.split("/").pop()?.split("#")[0].split("?")[0];
};

export function urlIncludesFile(url: string, fileExtension: string) {
  return decodeURIComponent(url).match(new RegExp(`([^/]+\\.${fileExtension})`))?.[1];
}

export async function safeFetch(url: string, referer: string | undefined, options?: RequestInit) {
  try {
    const response = await fetch(url, {
      ...(referer && { referrer: referer }),
      ...{
        credentials: "include"
      }, ...options
    });
    if (response.ok == true) {
      return response;
    } else {
      throw Error("Error in fetch(" + response.status + "): " + response.statusText);
    }
  } catch (err: any) {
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
export function Log(type: LogType, num: string, log: string, attach?: any) {
  if (import.meta.env.PROD)
    return;

  if (log.includes("api/debug/client-logs"))
    return;

  console.log(new Date().toLocaleTimeString() + " - " + LogType[type] + " - " + num.toString() + " - " + log);
  if (attach)
    console.log(attach);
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
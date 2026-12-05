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

// Scratch space for downloads: each download gets a directory in the Origin Private File System (OPFS) that holds
// its segments and its output. Bytes live on disk, not in the JS heap: a 1 GB video does not need 1 GB of RAM.
// Only the offscreen document / background page calls this; Workers reach the same files by name.

import { CustomSource } from "mediabunny";
import { Log, LogType } from "../common";

const ROOT = "streamdl";
let counter = 0;

async function rootDir(): Promise<any> {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
}

/** Directories left by an earlier document (its downloads are gone): removed once, before the first new scratch. */
const staleRemoved: Promise<void> = (async () => {
  try {
    const root = await rootDir();
    const names: string[] = [];
    for await (const name of root.keys())
      names.push(name);
    for (const name of names)
      await root.removeEntry(name, { recursive: true });
  } catch (e: any) {
    Log(LogType.WARN, "#scratch", "could not remove stale scratch: " + (e?.message ?? e));
  }
})();

/** A new, empty scratch directory; returns its name. */
export async function newScratch(): Promise<string> {
  await staleRemoved;
  const name = Date.now().toString(36) + "-" + (counter++).toString(36);
  await (await rootDir()).getDirectoryHandle(name, { create: true });
  return name;
}

export async function scratchDir(name: string): Promise<any> {
  return (await rootDir()).getDirectoryHandle(name);
}

/** Delete a scratch directory with everything in it. Retries briefly: a file may still be closing. */
export async function removeScratch(name: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await (await rootDir()).removeEntry(name, { recursive: true });
      return;
    } catch (e: any) {
      if (e?.name === "NotFoundError")
        return;
      if (attempt >= 5) {
        Log(LogType.WARN, "#scratch", "could not remove " + name + ": " + (e?.message ?? e));
        return;
      }
      await new Promise(r => setTimeout(r, 200));
    }
  }
}

/** Names of the scratch directories that exist (diagnostics and tests). */
export async function listScratch(): Promise<string[]> {
  const names: string[] = [];
  for await (const name of (await rootDir()).keys())
    names.push(name);
  return names;
}

/**
 * One logical file made of several parts (segment files, or in-memory blobs), read on demand. mediabunny reads
 * the input through this, so the segments are never concatenated on disk and never loaded all at once.
 */
export function concatSource(parts: Blob[]): CustomSource {
  const starts: number[] = [];
  let total = 0;
  for (const p of parts) {
    starts.push(total);
    total += p.size;
  }
  return new CustomSource({
    getSize: () => total,
    // mediabunny asks for [start, end) and expects exactly end - start bytes back
    read: async (start: number, end: number) => {
      const out = new Uint8Array(end - start);
      let pos = start;
      let written = 0;
      for (let i = 0; i < parts.length && pos < end; i++) {
        const s = starts[i], e = s + parts[i].size;
        if (e <= pos)
          continue;
        const from = pos - s, to = Math.min(end, e) - s;
        const piece = new Uint8Array(await parts[i].slice(from, to).arrayBuffer());
        if (piece.length === end - start)
          return piece;   // the whole request is one part: no copy
        out.set(piece, written);
        written += to - from;
        pos = s + to;
      }
      return out;
    },
    maxCacheSize: 2 << 20,
    // reads from disk-backed files are cheap in bulk: prefetch around each read instead of one read per request
    prefetchProfile: "fileSystem"
  });
}

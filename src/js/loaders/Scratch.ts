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

// Each download gets a scratch directory in the Origin Private File System (OPFS) for its segments and output.
// The bytes are on disk, not in the JS heap, so a 1 GB video does not need 1 GB of RAM.
// Only the offscreen document or background page calls this. Workers open the same files by name.

import { CustomSource } from "mediabunny";
import { Log, LogType } from "../common";

const ROOT = "streamdl";
let counter = 0;

async function rootDir(): Promise<any> {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
}

/** Removes directories of an earlier document once, before the first new scratch. Their downloads are gone. */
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

/** Makes a new, empty scratch directory and returns its name. */
export async function newScratch(): Promise<string> {
  await staleRemoved;
  const name = Date.now().toString(36) + "-" + (counter++).toString(36);
  await (await rootDir()).getDirectoryHandle(name, { create: true });
  return name;
}

export async function scratchDir(name: string): Promise<any> {
  return (await rootDir()).getDirectoryHandle(name);
}

/** Deletes a scratch directory and its contents. It tries again for a short time, because a file can still be closing. */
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
 * One logical file from many parts (segment files or blobs), read on demand. mediabunny reads the input
 * through this, so the segments are never joined on disk or loaded together.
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
    // mediabunny asks for [start, end) and expects exactly end - start bytes.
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
          return piece;   // one part has all of the request, so no copy
        out.set(piece, written);
        written += to - from;
        pos = s + to;
      }
      return out;
    },
    maxCacheSize: 2 << 20,
    // Bulk reads from disk files are cheap, so prefetch around each read.
    prefetchProfile: "fileSystem"
  });
}

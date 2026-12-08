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

let pruned!: () => void;
/** Resolves when pruneScratch ran. A new scratch must not get a name that the cleanup removes. */
const prunedOnce = new Promise<void>(r => { pruned = r; });

/** File names and sizes in a scratch directory. Undefined when the directory is gone. */
export async function scratchFiles(name: string): Promise<Map<string, number> | undefined> {
  try {
    const dir = await scratchDir(name);
    const files = new Map<string, number>();
    for await (const [file, handle] of dir.entries())
      if (handle.kind === "file")
        files.set(file, (await handle.getFile()).size);
    return files;
  } catch {
    return undefined;
  }
}

/**
 * Cleanup of an earlier document, once at engine start. It keeps only the directories in `keep` (newest first),
 * while their total stays at or below `maxBytes`. Returns the files of the kept directories.
 */
export async function pruneScratch(keep: string[], maxBytes: number): Promise<Map<string, Map<string, number>>> {
  const kept = new Map<string, Map<string, number>>();
  try {
    const root = await rootDir();
    const names: string[] = [];
    for await (const name of root.keys())
      names.push(name);
    let total = 0;
    for (const name of keep.filter(n => names.includes(n))) {
      const files = await scratchFiles(name);
      const size = [...(files?.values() ?? [])].reduce((a, b) => a + b, 0);
      if (files && total + size <= maxBytes) {
        kept.set(name, files);
        total += size;
      }
    }
    for (const name of names)
      if (!kept.has(name))
        await root.removeEntry(name, { recursive: true });
  } catch (e: any) {
    Log(LogType.WARN, "#scratch", "could not remove stale scratch: " + (e?.message ?? e));
  } finally {
    pruned();
  }
  return kept;
}

/** Makes a new, empty scratch directory and returns its name. */
export async function newScratch(): Promise<string> {
  await prunedOnce;
  const name = Date.now().toString(36) + "-" + (counter++).toString(36);
  await (await rootDir()).getDirectoryHandle(name, { create: true });
  return name;
}

export async function scratchDir(name: string): Promise<any> {
  return (await rootDir()).getDirectoryHandle(name);
}

/** Deletes some files of a scratch directory. */
export async function removeFiles(name: string, files: string[]): Promise<void> {
  try {
    const dir = await scratchDir(name);
    for (const f of files)
      await dir.removeEntry(f).catch(() => { });
  } catch (e: any) {
    Log(LogType.WARN, "#scratch", "could not remove files of " + name + ": " + (e?.message ?? e));
  }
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

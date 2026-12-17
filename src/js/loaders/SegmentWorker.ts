/**
 * Copyright (C) 2026 Hari Saksena <antiquete@proton.me>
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
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
 *
 * The modifications by Tobias Mueller (2026) are free software: you can
 * redistribute and/or modify them under the terms of the GNU Affero General
 * Public License as published by the Free Software Foundation, either version 3
 * of the License, or (at your option) any later version.
 *
 * Section 13 of the GNU GPL v3 permits combining this file with work licensed
 * under the GNU AGPL v3. Segmentum as a whole is distributed under the GNU Affero
 * General Public License, version 3 or later (see COPYING). The upstream parts of
 * this file remain available under the GNU GPL, version 3 or later (see
 * LICENSES/GPL-3.0-or-later.txt).
 */

// Writes one segment at a time into its scratch file (see Scratch.ts) as the bytes arrive.
// A segment never stays in memory. Only Workers can use the sync access handle that opens the file.

import { safeFetch } from "../common";
import { Aes128CbcDecryptor } from "./aes";

let identifier: number;
let url: string;
let referer: string;
let range: { start: number, end?: number } | undefined;
let dirName = "";
let fileName = "";
/** HLS audio segments start with an ID3 tag. The worker drops it during the write. */
let strip = false;
/** AES-128 (HLS EXT-X-KEY METHOD=AES-128): key URL and 16-byte IV of the current segment. */
let keyInfo: { uri: string, iv: Uint8Array } | undefined;
let paused: boolean = false;
/** Bytes of the file that an earlier engine wrote. The fetch continues after them (Range). */
let resumeAt = 0;
/** A segment is assigned and not yet complete or cleared. */
let inFlight = false;
/** Increments at each pause, clear and new segment. A download loop that sees a different value stops. */
let generation = 0;
let stream: ReadableStreamDefaultReader<Uint8Array<ArrayBufferLike>> | undefined;
/** Aborts the active request at pause, clear or new segment, also before the server answers. */
let controller: AbortController | undefined;
let access: any;   // FileSystemSyncAccessHandle of the segment file, open while the segment is active

// Progress of the current segment
let raw = 0;        // bytes from the server, before the ID3 tag is dropped
let written = 0;    // bytes of payload in the file
let head: Uint8Array[] = [];
let headLen = 0;
let headDone = true;   // the first 10 bytes are known (ID3 or not)
let skip = 0;          // ID3 bytes still to drop
// Byte range: bytes to drop before the range (the server ignored Range), and bytes still necessary.
let drop = 0;
let left = Infinity;

// AES-128-CBC, decrypted as the bytes arrive (aes.ts does not allocate for each chunk).
let decryptor: Aes128CbcDecryptor | undefined;
/** Keys by URL. Many segments usually share a key, and each worker fetches it once. */
const keys = new Map<string, Promise<Uint8Array>>();

function resetProgress(stripTag: boolean) {
    raw = 0;
    written = 0;
    head = [];
    headLen = 0;
    headDone = !stripTag;
    skip = 0;
    drop = 0;
    left = Infinity;
    decryptor = undefined;
}

async function loadKey(uri: string): Promise<Uint8Array> {
    let p = keys.get(uri);
    if (!p) {
        p = (async () => {
            const raw = new Uint8Array(await (await safeFetch(uri, referer)).arrayBuffer());
            if (raw.length !== 16)
                throw new Error("AES-128 key is " + raw.length + " bytes, not 16: " + uri);
            return raw;
        })();
        keys.set(uri, p);
        p.catch(() => keys.delete(uri));
    }
    return p;
}

/** Size of a leading ID3v2 tag (header, body and footer), 0 when there is none. */
function id3Length(h: Uint8Array): number {
    if (h.length < 10 || h[0] !== 0x49 || h[1] !== 0x44 || h[2] !== 0x33)
        return 0;
    const size = ((h[6] & 0x7f) << 21) | ((h[7] & 0x7f) << 14) | ((h[8] & 0x7f) << 7) | (h[9] & 0x7f);
    return 10 + size + ((h[5] & 0x10) ? 10 : 0);
}

function concat(parts: Uint8Array[], length: number): Uint8Array {
    const out = new Uint8Array(length);
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

/** Writes a chunk of the segment (after the ID3 tag, if the worker drops it). */
function feed(chunk: Uint8Array) {
    if (!headDone) {
        head.push(chunk.slice());   // the decryptor reuses its output buffer
        headLen += chunk.length;
        if (headLen < 10)
            return;
        chunk = concat(head, headLen);
        head = [];
        headLen = 0;
        headDone = true;
        skip = id3Length(chunk);
    }
    if (skip > 0) {
        if (chunk.length <= skip) {
            skip -= chunk.length;
            return;
        }
        chunk = chunk.subarray(skip);
        skip = 0;
    }
    access.write(chunk, { at: written });
    written += chunk.length;
}

async function openFile(): Promise<any> {
    const root = await navigator.storage.getDirectory();
    const dir = await (await root.getDirectoryHandle("streamdl")).getDirectoryHandle(dirName);
    const fh = await dir.getFileHandle(fileName, { create: true });
    return (fh as any).createSyncAccessHandle();
}

function closeAccess() {
    try { access?.close(); } catch { }
    access = undefined;
}

function set(index: number, urlSet: string, refererSet: string, rangeSet: { start: number, end?: number } | undefined, dir: string, file: string, stripSet: boolean, keySet?: { uri: string, iv: Uint8Array }, offset = 0) {
    keyInfo = keySet;
    identifier = index;
    url = urlSet;
    referer = refererSet;
    range = rangeSet;
    dirName = dir;
    fileName = file;
    strip = stripSet;
    paused = false;
    inFlight = true;
    generation++;
    abortRequest();
    closeAccess();   // abandon a segment that is still open from before
    resetProgress(strip);
    resumeAt = offset;
    begin(true);
}

/** Fetches the segment (or its remaining part) and writes it. `fresh` starts the file again. */
async function begin(fresh: boolean) {
    const gen = generation;
    try {
        if (!access) {
            access = await openFile();
            if (gen !== generation) {
                closeAccess();
                throw null;
            }
        }
        if (fresh) {
            access.truncate(resumeAt);
            raw = written = resumeAt;
            resumeAt = 0;
        }
        if (keyInfo && !decryptor) {
            const key = await loadKey(keyInfo.uri);
            if (gen !== generation)
                throw null;
            decryptor = new Aes128CbcDecryptor(key, keyInfo.iv);
        }

        // After a pause, continue where the file stops. A full segment starts at its beginning.
        let init: RequestInit | undefined;
        if (range)
            init = { headers: { Range: `bytes=${range.start + raw}-${range.end ?? ""}` } };
        else if (raw > 0)
            init = { headers: { Range: `bytes=${raw}-` } };

        controller = new AbortController();
        let res = await safeFetch(url, referer, { ...init, signal: controller.signal });
        if (gen !== generation)
            throw null;
        if (res.status === 200 && raw > 0) {
            // The server ignored the Range header, so start the segment again.
            access.truncate(0);
            resetProgress(strip);
        }
        if (range) {
            // A byte range of a larger file. A server that ignores Range sends the full file.
            const length = range.end !== undefined ? range.end - range.start + 1 : Infinity;
            drop = res.status === 200 ? range.start : 0;
            left = length - raw;
        }

        stream = res.body?.getReader();
        if (!stream)
            throw Error("LOADER(START): Server response missing.");

        // Write each chunk to disk as it arrives.
        while (true) {
            const r = await stream.read();

            if (paused || gen !== generation)
                throw null;

            let value = r.value;
            if (value && drop > 0) {
                const d = Math.min(drop, value.length);
                drop -= d;
                value = value.subarray(d);
            }
            let end = r.done;
            if (value && value.length >= left) {
                value = value.subarray(0, left);
                end = true;
            }
            if (value && value.length > 0) {
                raw += value.length;
                left -= value.length;
                const plain = decryptor ? decryptor.update(value) : value;
                if (plain.length > 0)
                    feed(plain);
                sendMessage("progress", {
                    segmentDone: raw,
                    deltaBytes: value.length
                });
            }

            if (end) {
                if (!r.done)
                    stream.cancel().catch(() => { });
                break;
            }
        }
        if (decryptor) {
            const plain = decryptor.final();
            if (plain.length > 0)
                feed(plain);
        }
        if (!headDone && headLen > 0) {
            // Fewer than 10 bytes: nothing to decide, so write them as they are.
            access.write(concat(head, headLen), { at: written });
            written += headLen;
            head = [];
            headLen = 0;
            headDone = true;
        }
        access.flush();
        closeAccess();
        inFlight = false;

        sendMessage("complete", {
            size: written,
            raw
        });
    }
    catch (e: any) {
        // null means a stop on purpose. Pause or clear aborts the request with an AbortError, also on purpose.
        if (e !== null && gen === generation && !paused) {
            console.error(e?.message);
            closeAccess();
            inFlight = false;
            sendMessage("interrupt", { error: String(e?.message ?? e), url });
        }
    }
}

onmessage = (e) => {
    if (e.data.message == "start") {
        set(e.data.index, e.data.url, e.data.referer, e.data.range, e.data.dir, e.data.file, !!e.data.strip, e.data.key, Number(e.data.offset) || 0);
    }
    else if (e.data.message == "pause") {
        paused = true;
        generation++;
        abortRequest();
    }
    else if (e.data.message == "resume") {
        paused = false;
        if (inFlight)
            begin(false);
    }
    else if (e.data.message == "clear") {
        generation++;
        identifier = -1;
        url = "";
        referer = "";
        range = undefined;
        keyInfo = undefined;
        paused = false;
        inFlight = false;
        abortRequest();
        closeAccess();
        resetProgress(false);
        postMessage({ message: "cleared" });
    }
}

function abortRequest() {
    stream?.cancel().catch(() => { });
    stream = undefined;
    controller?.abort();
    controller = undefined;
}

function sendMessage(message: string, data: any = {}) {
    postMessage({
        message: message,
        index: identifier,
        data: data
    });
}

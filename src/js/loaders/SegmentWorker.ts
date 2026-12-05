/**
 * Copyright (C) 2026 Hari Saksena <antiquete@proton.me>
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
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
 */

// Writes one segment at a time into its file in the scratch directory (see Scratch.ts) as the bytes arrive, so
// a segment never sits in memory. The file is opened with a sync access handle, which only Workers may use.

import { safeFetch } from "../common";

let identifier: number;
let url: string;
let referer: string;
let range: { start: number, end?: number } | undefined;
let dirName = "";
let fileName = "";
/** HLS audio segments start with an ID3 tag; it is dropped while writing. */
let strip = false;
let paused: boolean = false;
/** A segment is assigned and not yet complete (or cleared). */
let inFlight = false;
/** Bumped on every pause, clear and new segment: a download loop that sees another value stops. */
let generation = 0;
let stream: ReadableStreamDefaultReader<Uint8Array<ArrayBufferLike>> | undefined;
let access: any;   // FileSystemSyncAccessHandle of the segment file, open while the segment is in flight

// Progress of the current segment
let raw = 0;        // bytes received from the server (before the ID3 tag is dropped)
let written = 0;    // bytes of payload in the file
let head: Uint8Array[] = [];
let headLen = 0;
let headDone = true;   // the first 10 bytes are known (ID3 or not)
let skip = 0;          // ID3 bytes still to drop

function resetProgress(stripTag: boolean) {
    raw = 0;
    written = 0;
    head = [];
    headLen = 0;
    headDone = !stripTag;
    skip = 0;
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

/** Write a chunk of the segment (after the ID3 tag, if one is dropped). */
function feed(chunk: Uint8Array) {
    if (!headDone) {
        head.push(chunk);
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

function set(index: number, urlSet: string, refererSet: string, rangeSet: { start: number, end?: number } | undefined, dir: string, file: string, stripSet: boolean) {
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
    closeAccess();   // a segment left open by an earlier one is abandoned
    resetProgress(strip);
    begin(true);
}

/** Fetch (or fetch the rest of) the segment and write it. `fresh` starts the file over. */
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
        if (fresh)
            access.truncate(0);

        // Continue where the file stops (after a pause); a whole segment starts at its beginning
        let init: RequestInit | undefined;
        if (range)
            init = { headers: { Range: `bytes=${range.start + raw}-${range.end ?? ""}` } };
        else if (raw > 0)
            init = { headers: { Range: `bytes=${raw}-` } };

        let res = await safeFetch(url, referer, init);
        if (gen !== generation)
            throw null;
        if (res.status === 200 && raw > 0) {
            // The server ignored the Range header: start the segment over
            access.truncate(0);
            resetProgress(strip);
        }

        stream = res.body?.getReader();
        if (!stream)
            throw Error("LOADER(START): Server response missing.");

        // Read all chunks, writing each one to disk
        while (true) {
            const r = await stream.read();

            // Detect pause or clear
            if (paused || gen !== generation)
                throw null;

            if (r.value) {
                raw += r.value.length;
                feed(r.value);
                sendMessage("progress", {
                    segmentDone: raw,
                    deltaBytes: r.value.length
                });
            }

            if (r.done)
                break;
        }
        if (!headDone && headLen > 0) {
            // Shorter than 10 bytes: nothing to decide, keep it as it is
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
            size: written
        });
    }
    catch (e: any) {
        if (e !== null) {
            console.error(e?.message);
            closeAccess();
            inFlight = false;
            sendMessage("interrupt", { error: String(e?.message ?? e), url });
        }
    }
}

onmessage = (e) => {
    if (e.data.message == "start") {
        set(e.data.index, e.data.url, e.data.referer, e.data.range, e.data.dir, e.data.file, !!e.data.strip);
    }
    else if (e.data.message == "pause") {
        paused = true;
        generation++;
        stream?.cancel().catch(() => { });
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
        paused = false;
        inFlight = false;
        stream?.cancel().catch(() => { });
        closeAccess();
        resetProgress(false);
        postMessage({ message: "cleared" });
    }
}

function sendMessage(message: string, data: any = {}) {
    postMessage({
        message: message,
        index: identifier,
        data: data
    });
}

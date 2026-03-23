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

import { safeFetch } from "../common";

let identifier: number;
let url: string;
let referer: string;
let range: { start: number, end?: number } | undefined;
let bytes: Uint8Array<ArrayBufferLike>[];
let paused: boolean = false;

function set(index: number, urlSet: string, refererSet: string, rangeSet: { start: number, end?: number } | undefined) {
    identifier = index;
    url = urlSet;
    referer = refererSet;
    range = rangeSet;
    bytes = [];
    paused = false;

    start();
}


async function start() {
    try {
        // Fetch download
        let res = await safeFetch(url, referer, range && {
            headers: {
                Range: `bytes=${range.start + bytes.length}-${range.end ?? ""}`
            }
        });

        const stream = res.body?.getReader();
        if (!stream)
            throw Error("LOADER(START): Server response missing.");

        // Start progress tracker and emit started event in case first chunk
        if (bytes.length = 0)
            sendMessage("started");

        // Read all chunks
        while (true) {
            // Detect paused
            if (paused)
                throw null;

            // Read chunk
            let reader = await stream.read();
            if (reader.done) {
                break;
            }

            // Concatenate chunk
            bytes.push(reader.value);
            sendMessage("progress", {
                segmentDone: bytes.reduce((sum, byte) => sum + byte.length, 0),
                deltaBytes: reader.value.length
            });
        }
        sendMessage("complete", {
            bytes: bytes
        });
    }
    catch (e: any) {
        if (e !== null) {
            console.error(e.message);
            sendMessage("interrupt");
        }
    }
}

onmessage = (e) => {
    if (e.data.message == "start") {
        set(e.data.index, e.data.url, e.data.referer, e.data.range);
    }
    else if (e.data.message == "pause") {
        paused = true;
    }
    else if (e.data.message == "resume") {
        paused = false;
        start();
    }
}

function sendMessage(message: string, data: any = {}) {
    postMessage({
        message: message,
        index: identifier,
        data: data
    });
}
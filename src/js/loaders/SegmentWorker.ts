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
let stream: ReadableStreamDefaultReader<Uint8Array<ArrayBufferLike>> | undefined;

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
            },
        });

        if (!res.ok) {
            const body = await res.text().catch(() => "<unreadable>");
            console.error("Fetch HTTP error:", {
                url: res.url,
                status: res.status,
                statusText: res.statusText,
                body,
                headers: Object.fromEntries(res.headers.entries()),
            });
            throw new Error(`HTTP ${res.status}: ${body}`);
        }

        stream = res.body?.getReader();
        if (!stream)
            throw Error("LOADER(START): Server response missing.");

        // Start progress tracker and emit started event in case first chunk
        if (bytes.length = 0)
            sendMessage("started");

        // Read all chunks
        while (true) {
            // Read chunk
            let reader = await stream.read();

            // Detect pause or clear
            if (paused == true || url == "")
                throw null;

            // Concatenate chunk
            if (reader.value) {
                bytes.push(reader.value);
                sendMessage("progress", {
                    segmentDone: bytes.reduce((sum, byte) => sum + byte.length, 0),
                    deltaBytes: reader.value.length
                });
            }

            if (reader.done)
                break;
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
        stream?.cancel();
    }
    else if (e.data.message == "resume") {
        paused = false;
        start();
    }
    else if (e.data.message == "clear") {
        identifier = -1;
        url = "";
        referer = "";
        range = undefined;
        bytes = [];
        paused = false;
    }
}

function sendMessage(message: string, data: any = {}) {
    postMessage({
        message: message,
        index: identifier,
        data: data
    });
}
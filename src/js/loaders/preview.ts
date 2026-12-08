/**
 * Copyright (C) 2026 Tobias Mueller
 *
 * This file is part of StreamDL.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { ALL_FORMATS, BufferSource, BufferTarget, Conversion, Input, Mp4OutputFormat, Output } from "mediabunny";
import { safeFetch } from "../common";
import { hooks } from "../engine/hooks";
import { Aes128CbcDecryptor } from "./aes";
import { FileLoader } from "./file";
import type { Loader, Segment } from "./Loader";

/** Limits of one preview. The popup holds the result in memory. */
export const PREVIEW_MAX_BYTES = 8 << 20;
export const PREVIEW_SECONDS = 10;
/** A plain file: only its start. The moov of a fast-start MP4 is there. */
export const PREVIEW_FILE_BYTES = 2 << 20;

export class PreviewError extends Error {
  constructor(public code: "drm" | "none" | "large" | "format", message: string) {
    super(message);
    this.name = "PreviewError";
  }
}

/** The init segments and the first media segment of a track. */
function firstSegments(segments: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of segments) {
    out.push(s);
    if (s.duration !== undefined)
      return out;
  }
  return out;
}

/** Reads a response body, at most `max` bytes. A longer body is cut: its start still demuxes. */
async function readCapped(res: Response, max: number, signal: AbortSignal): Promise<Uint8Array> {
  const reader = res.body!.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const r = await reader.read();
      if (r.done)
        break;
      parts.push(r.value);
      size += r.value.length;
    }
  } finally {
    // Stops the transfer at once (cap, abort or error).
    reader.cancel().catch(() => { });
  }
  if (signal.aborted)
    throw new DOMException("preview stopped", "AbortError");
  const out = new Uint8Array(Math.min(size, max));
  let at = 0;
  for (const p of parts) {
    const n = Math.min(p.length, out.length - at);
    out.set(p.subarray(0, n), at);
    at += n;
  }
  return out;
}

async function fetchPart(s: Segment, referer: string, left: number, signal: AbortSignal, keys: Map<string, Uint8Array>): Promise<Uint8Array> {
  if (s.inline)
    return s.inline as Uint8Array;
  const range = s.range ? `bytes=${s.range.start}-${s.range.end}` : undefined;
  const res = await safeFetch(s.url, referer, { signal, ...(range && { headers: { Range: range } }) });
  // A server that ignores Range sends the full file: skip to the range.
  const skip = s.range && res.status === 200 ? s.range.start : 0;
  const want = s.range ? Math.min(left, s.range.end - s.range.start + 1) : left;
  let bytes = (await readCapped(res, skip + want, signal)).subarray(skip);
  if (s.key) {
    let key = keys.get(s.key.uri);
    if (!key) {
      key = new Uint8Array(await (await safeFetch(s.key.uri, referer, { signal })).arrayBuffer());
      if (key.length !== 16)
        throw new Error("AES-128 key is " + key.length + " bytes, not 16");
      keys.set(s.key.uri, key);
    }
    const d = new Aes128CbcDecryptor(key, s.key.iv);
    const head = d.update(bytes.subarray(0, bytes.length - bytes.length % 16)).slice();
    // A cut segment has no padding at its end.
    bytes = bytes.length >= want ? head : concat([head, d.final()]);
  }
  return bytes;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * Makes a short MP4 of the selected quality: the first segment, or the start of a plain file.
 * Same Referer and cookies as a download. All data stays in memory.
 */
export async function makePreview(loader: Loader, signal: AbortSignal, maxBytes = PREVIEW_MAX_BYTES): Promise<Uint8Array> {
  const track = loader.videoTrack;
  if (!track || track.segments.length === 0)
    throw new PreviewError("none", "no segment to preview");
  if (track.name.includes("[DRM]"))
    throw new PreviewError("drm", "DRM-protected: no preview");
  const isFile = loader instanceof FileLoader;
  const parts = isFile ? [{ ...track.segments[0], range: { start: 0, end: PREVIEW_FILE_BYTES - 1 } }] : firstSegments(track.segments);
  await hooks.host.setReferer(parts.map(s => s.url).concat(parts.flatMap(s => s.key ? [s.key.uri] : [])).filter(u => u.startsWith("http")), loader.referer);
  const keys = new Map<string, Uint8Array>();
  const data: Uint8Array[] = [];
  let left = PREVIEW_MAX_BYTES;
  for (const s of parts) {
    if (left <= 0)
      break;
    const b = await fetchPart(s, loader.referer, left, signal, keys);
    data.push(b);
    left -= b.length;
  }
  if (signal.aborted)
    throw new DOMException("preview stopped", "AbortError");

  const input = new Input({ formats: ALL_FORMATS, source: new BufferSource(concat(data)) });
  const target = new BufferTarget();
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  let conversion: Conversion | undefined;
  const stop = () => { void conversion?.cancel().catch(() => { }); };
  signal.addEventListener("abort", stop);
  try {
    let first: number;
    try {
      first = await input.getFirstTimestamp();
      conversion = await Conversion.init({ input, output, trim: { start: first, end: first + PREVIEW_SECONDS } });
    } catch (e: any) {
      throw new PreviewError("format", "the format cannot be read from its start (" + (e?.message ?? e) + ")");
    }
    if (!conversion.isValid)
      throw new PreviewError("format", "no track can go into an MP4");
    await conversion.execute();
  } finally {
    signal.removeEventListener("abort", stop);
    input.dispose();
  }
  if (signal.aborted)
    throw new DOMException("preview stopped", "AbortError");
  const out = new Uint8Array(target.buffer ?? new ArrayBuffer(0));
  if (out.length === 0)
    throw new PreviewError("format", "the preview is empty");
  if (out.length > maxBytes)
    throw new PreviewError("large", `the preview is too large (${out.length} bytes)`);
  return out;
}

/** Base64 survives the JSON messages of Chromium (offscreen document, service worker, popup). */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

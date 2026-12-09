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

// WebM in DASH (SegmentBase): the index is the Matroska Cues element, as the sidx is for MP4.
// The init range has the EBML header, the Segment start, Info and Tracks. Cue positions are relative to the Segment data.

const ID = {
  Segment: 0x18538067, Info: 0x1549A966, TimestampScale: 0x2AD7B1, Duration: 0x4489, Cues: 0x1C53BB6B,
  CuePoint: 0xBB, CueTime: 0xB3, CueTrackPositions: 0xB7, CueClusterPosition: 0xF1
};

/** Number of bytes of an EBML variable-size integer, from its first byte. */
function width(first: number): number {
  let n = 1;
  while (n <= 8 && !(first & (0x80 >> (n - 1))))
    n++;
  return n;
}

/** The header of the EBML element at `p`: ID, size (-1: unknown) and the start of its data. */
function head(b: Uint8Array, p: number): { id: number, size: number, data: number } {
  const il = width(b[p]);
  let id = 0;
  for (let i = 0; i < il; i++)
    id = id * 256 + b[p + i];
  const sl = width(b[p + il]);
  let size = b[p + il] & (0xff >> sl);
  let ones = size === (0xff >> sl);
  for (let i = 1; i < sl; i++) {
    size = size * 256 + b[p + il + i];
    ones &&= b[p + il + i] === 0xff;
  }
  return { id, size: ones ? -1 : size, data: p + il + sl };
}

/** The elements in b[from, to). An element of unknown size reaches to `to`. */
function elements(b: Uint8Array, from: number, to: number): { id: number, data: number, end: number }[] {
  const out: { id: number, data: number, end: number }[] = [];
  for (let p = from; p + 2 <= to;) {
    const h = head(b, p);
    const end = h.size < 0 ? to : h.data + h.size;
    out.push({ id: h.id, data: h.data, end: Math.min(end, to) });
    p = end;
  }
  return out;
}

const uint = (b: Uint8Array, from: number, to: number) => {
  let v = 0;
  for (let i = from; i < to; i++)
    v = v * 256 + b[i];
  return v;
};

/** True when `b` starts with a Cues element: the index range of a WebM representation. */
export function isCues(b: Uint8Array): boolean {
  return b.length >= 4 && uint(b, 0, 4) === ID.Cues;
}

/** From an init range: where the Segment data starts (cue positions count from there), the time unit and the duration. */
export function webmInit(init: Uint8Array): { segmentData: number, nsPerTick: number, duration?: number } {
  const top = elements(init, 0, init.length).find(e => e.id === ID.Segment);
  if (!top)
    throw new Error("WebM: no Segment in the initialization range");
  let nsPerTick = 1e6;
  let duration: number | undefined;
  const info = elements(init, top.data, top.end).find(e => e.id === ID.Info);
  for (const e of info ? elements(init, info.data, info.end) : []) {
    if (e.id === ID.TimestampScale)
      nsPerTick = uint(init, e.data, e.end);
    else if (e.id === ID.Duration) {
      const dv = new DataView(init.buffer, init.byteOffset + e.data, e.end - e.data);
      duration = e.end - e.data === 4 ? dv.getFloat32(0) : e.end - e.data === 8 ? dv.getFloat64(0) : undefined;
    }
  }
  return { segmentData: top.data, nsPerTick, duration };
}

/** The clusters that the Cues list: position (from the Segment data) and time, both in ticks. Sorted, one for each position. */
export function parseCues(cues: Uint8Array): { pos: number, time: number }[] {
  const root = elements(cues, 0, cues.length).find(e => e.id === ID.Cues);
  if (!root)
    throw new Error("WebM: no Cues in the index range");
  const byPos = new Map<number, number>();
  for (const point of elements(cues, root.data, root.end).filter(e => e.id === ID.CuePoint)) {
    const kids = elements(cues, point.data, point.end);
    const time = kids.find(k => k.id === ID.CueTime);
    const positions = kids.find(k => k.id === ID.CueTrackPositions);
    const pos = positions && elements(cues, positions.data, positions.end).find(k => k.id === ID.CueClusterPosition);
    if (time && pos) {
      const p = uint(cues, pos.data, pos.end);
      byPos.set(p, Math.min(byPos.get(p) ?? Infinity, uint(cues, time.data, time.end)));
    }
  }
  return [...byPos].map(([pos, time]) => ({ pos, time })).sort((a, b) => a.pos - b.pos);
}

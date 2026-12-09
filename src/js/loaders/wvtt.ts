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

// WebVTT in MP4 ("wvtt", ISO 14496-30), as DASH uses it.
// An init segment has the timescale. A media segment has fragments (moof + mdat).
// Each sample is one time span. It holds "vttc" boxes (cues) or one "vtte" box (a gap).

interface Box { type: string, data: number, end: number }

const type4 = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

/** The boxes in b[from, to). A box with size 0 reaches to `to`. */
function boxesIn(b: Uint8Array, from: number, to: number): Box[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const out: Box[] = [];
  for (let p = from; p + 8 <= to;) {
    let size = dv.getUint32(p);
    let head = 8;
    if (size === 1 && p + 16 <= to) {
      size = Number(dv.getBigUint64(p + 8));
      head = 16;
    } else if (size === 0)
      size = to - p;
    if (size < head)
      break;
    out.push({ type: type4(b, p + 4), data: p + head, end: Math.min(p + size, to) });
    p += size;
  }
  return out;
}

const find = (b: Uint8Array, within: Box | undefined, type: string, from = within?.data ?? 0, to = within?.end ?? b.length) =>
  boxesIn(b, from, to).find(x => x.type === type);

/** The timescale of the track in an init segment (moov > trak > mdia > mdhd). Undefined when there is none. */
export function initTimescale(init: Uint8Array): number | undefined {
  let box: Box | undefined = find(init, undefined, "moov");
  for (const name of ["trak", "mdia", "mdhd"])
    box = box && find(init, box, name);
  if (!box)
    return undefined;
  const dv = new DataView(init.buffer, init.byteOffset, init.byteLength);
  const t = dv.getUint32(box.data + (init[box.data] === 1 ? 20 : 12));
  return t || undefined;
}

/** WebVTT time stamp of `t` seconds. */
function stamp(t: number): string {
  const ms = Math.round(Math.max(0, t) * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}.${p(ms % 1000, 3)}`;
}

/** A cue with its time span (seconds), its text and its identifier. `cut`: it starts at the start of a fragment. */
export interface WvttCue { start: number, end: number, text: string, iden: string, cut: boolean }

/**
 * The cues in a media segment: times are media times (tfdt plus the sample durations), in seconds.
 * `timescale`: from the init segment, else 1000.
 */
export function wvttCues(seg: Uint8Array, timescale = 1000): WvttCue[] {
  const dv = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
  const dec = new TextDecoder();
  const cues: WvttCue[] = [];
  for (const moof of boxesIn(seg, 0, seg.length).filter(b => b.type === "moof")) {
    const moofStart = moof.data - 8;
    for (const traf of boxesIn(seg, moof.data, moof.end).filter(b => b.type === "traf")) {
      const tfhd = find(seg, traf, "tfhd");
      const tfdt = find(seg, traf, "tfdt");
      if (!tfhd)
        continue;
      const flags = dv.getUint32(tfhd.data) & 0xffffff;
      let q = tfhd.data + 8;
      let base = moofStart;
      if (flags & 1) {
        base = Number(dv.getBigUint64(q));
        q += 8;
      }
      if (flags & 2)
        q += 4;
      const defDuration = flags & 8 ? dv.getUint32(q) : 0;
      if (flags & 8)
        q += 4;
      const defSize = flags & 0x10 ? dv.getUint32(q) : 0;
      let time = tfdt ? (seg[tfdt.data] === 1 ? Number(dv.getBigUint64(tfdt.data + 4)) : dv.getUint32(tfdt.data + 4)) : 0;
      const fragmentStart = time;
      // Each trun gives the sizes and durations of consecutive samples. The data follows in the mdat.
      let next = NaN;
      for (const trun of boxesIn(seg, traf.data, traf.end).filter(b => b.type === "trun")) {
        const tf = dv.getUint32(trun.data) & 0xffffff;
        const count = dv.getUint32(trun.data + 4);
        let r = trun.data + 8;
        let pos = isNaN(next) ? base : next;
        if (tf & 1) {
          pos = base + dv.getInt32(r);
          r += 4;
        }
        if (tf & 4)
          r += 4;
        for (let i = 0; i < count; i++) {
          const duration = tf & 0x100 ? dv.getUint32(r + 0) : defDuration;
          if (tf & 0x100)
            r += 4;
          const size = tf & 0x200 ? dv.getUint32(r) : defSize;
          if (tf & 0x200)
            r += 4;
          if (tf & 0x400)
            r += 4;
          if (tf & 0x800)
            r += 4;
          for (const box of boxesIn(seg, pos, Math.min(pos + size, seg.length)).filter(b => b.type === "vttc")) {
            const payl = find(seg, box, "payl");
            const iden = find(seg, box, "iden");
            const text = payl ? dec.decode(seg.subarray(payl.data, payl.end)).trim() : "";
            if (text)
              cues.push({
                start: time / timescale, end: (time + duration) / timescale, text,
                iden: iden ? dec.decode(seg.subarray(iden.data, iden.end)) : "", cut: time === fragmentStart
              });
          }
          pos += size;
          time += duration;
        }
        next = pos;
      }
    }
  }
  return cues;
}

/**
 * WebVTT of cues in time order. A cue that crosses a fragment boundary is two samples:
 * a cue that continues the one before it (same identifier, else same text at the start of a fragment) is joined with it.
 */
export function wvttVtt(cues: WvttCue[]): string {
  const out: WvttCue[] = [];
  for (const c of cues) {
    const same = (p: WvttCue) => Math.abs(p.end - c.start) < 0.002 && (c.iden ? p.iden === c.iden : c.cut && !p.iden && p.text === c.text);
    const prev = out.findLast(same);
    if (prev)
      prev.end = c.end;
    else
      out.push({ ...c });
  }
  return "WEBVTT\n\n" + out.map(c => `${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}`).join("\n\n") + "\n";
}

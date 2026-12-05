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

// Merges segmented WebVTT (HLS subtitle renditions) into one file.

const TIME = /(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/g;

function seconds(h: string | undefined, m: string, s: string, ms: string): number {
  return Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000;
}

function stamp(t: number): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(h)}:${p(m)}:${p(s)}.${p(ms % 1000, 3)}`;
}

/** Seconds that X-TIMESTAMP-MAP adds to the cue times of a segment (MPEGTS - LOCAL). Undefined without a map. */
function mapping(header: string): number | undefined {
  const line = header.split("\n").find(l => l.startsWith("X-TIMESTAMP-MAP="));
  if (!line)
    return undefined;
  const mpegts = line.match(/MPEGTS:(\d+)/);
  const local = line.match(/LOCAL:((?:\d+:)?\d{2}:\d{2}[.,]\d{3})/);
  if (!mpegts)
    return undefined;
  let l = 0;
  if (local) {
    const m = /(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})/.exec(local[1])!;
    l = seconds(m[1], m[2], m[3], m[4]);
  }
  return Number(mpegts[1]) / 90000 - l;
}

/**
 * Merges WebVTT segments into one file on the timeline of the output video.
 * `origin` is the media timestamp (seconds) that is 0 in the output video.
 * With X-TIMESTAMP-MAP, cues move to media time (cue - LOCAL + MPEGTS/90000), then by -origin.
 * Without a map, cues are already relative to the start, plus `shifts[i]` for segment i (start of its DASH Period).
 * If cues go before 0, the map of the first segment becomes 0.
 * A cue that crosses a segment boundary repeats in the next segment. We keep it once.
 */
export function mergeWebVtt(segments: string[], origin: number, shifts: number[] = []): string {
  const parsed = segments.map(text => {
    text = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
    const blocks = text.split(/\n{2,}/);
    const header = blocks.shift() ?? "";
    return { header, blocks, map: mapping(header) };
  });
  const firstMap = parsed.find(p => p.map !== undefined)?.map;
  let base = origin;
  if (firstMap !== undefined) {
    // The earliest cue of the first segment with a map, as it would be in the output.
    const first = parsed.find(p => p.map !== undefined)!;
    for (const b of first.blocks) {
      const timing = b.split("\n").find(l => l.includes("-->"));
      if (timing) {
        const m = new RegExp(TIME.source).exec(timing);
        if (m && seconds(m[1], m[2], m[3], m[4]) + firstMap - base < -1)
          base = firstMap;
        break;
      }
    }
  }

  const out: string[] = [];
  const styles: string[] = [];
  const seen = new Set<string>();
  parsed.forEach((p, i) => {
    const shift = p.map !== undefined ? p.map - base : shifts[i] ?? 0;
    for (const block of p.blocks) {
      const b = block.replace(/^\n+|\n+$/g, "");
      if (!b)
        continue;
      if (/^(STYLE|REGION)\b/.test(b)) {
        if (i === 0)
          styles.push(b);
        continue;
      }
      if (/^NOTE\b/.test(b))
        continue;
      const lines = b.split("\n");
      const at = lines.findIndex(l => l.includes("-->"));
      if (at < 0)
        continue;
      let end = 0;
      let n = 0;
      lines[at] = lines[at].replace(TIME, (_all, h, m, s, ms) => {
        const t = seconds(h, m, s, ms) + shift;
        if (n++ === 1)
          end = t;
        return stamp(t);
      });
      if (end <= 0)
        continue;
      const cue = lines.slice(at).join("\n");
      if (seen.has(cue))
        continue;
      seen.add(cue);
      out.push(cue);
    }
  });
  return ["WEBVTT", ...styles, ...out].join("\n\n") + "\n";
}

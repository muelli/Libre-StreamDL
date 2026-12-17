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
 * along with StreamDL.  If not, see <http://www.gnu.org/licenses/>.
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

interface Rule {
  loader: string,
  match: {
    content_type?: RegExp,
    sources?: RegExp[],
    referers?: RegExp[]
  },
  comment?: string
}

export const rules: Rule[] = [
  {
    loader: "ENC1_SOURCE",
    match: {
      sources: [/abysscdn\.com\/\?v=/]
    },
    comment: "Rule for encryption type 1 from url"
  },
  {
    loader: "ENC1_REF",
    match: {
      referers: [/abysscdn\.com\/\?v=/]
    },
    comment: "Rule for encryption type 1 from referer"
  },
  {
    loader: "VIDEO_M3U8_REMOTE",
    match: {
      content_type: /mpegurl/,
    },
    comment: "Rule for detecting m3u8 from content type"
  },
  {
    loader: "VIDEO_M3U8_REMOTE",
    match: {
      sources: [/^[^?#]*\.m3u8(\?|#|$)/]
    },
    comment: "Rule for detecting m3u8 from url"
  },
  {
    loader: "VIDEO_DASH_XML",
    match: {
      content_type: /dash\+xml/
    },
    comment: "Rule for detecting dash+xml from content type"
  },
  {
    loader: "VIDEO_DASH_XML",
    match: {
      content_type: /xml|octet-stream|text\/plain/,
      sources: [/^[^?#]*\.mpd(\?|#|$)/]
    },
    comment: "Rule for detecting a DASH manifest from url (servers often send .mpd as generic XML)"
  },
  {
    loader: "VIDEO_FILE",
    match: {
      content_type: /^video\/(?!mp2t)/,
      sources: [/^(?!.*\.(m4s|cmf[va])(\?|$))/]
    },
    comment: "Rule for detecting video file excluding mp2t, ts, m4s, m4a, cmfv, cmfa"
  },
  {
    loader: "AUDIO_FILE",
    match: {
      content_type: /^audio\/(?!mp2t)/,
      sources: [/^(?!.*\.(m4s|cmf[va])(\?|$))/]
    },
    comment: "Rule for detecting audio file excluding mp2t, ts, m4s, m4a, cmfv, cmfa"
  },
  {
    loader: "VIDEO_DASH_JSON",
    match: {
      content_type: /[+/]json$/,
      sources: [
        /vimeocdn\.com.*playlist\.json(\?|$)/
      ]
    },
    comment: "Rule for detecting dash+json from url"
  },
  {
    loader: "SUB_VTT",
    match: {
      content_type: /vtt/
    },
    comment: "Rule for detecting vtt subtitles"
  },
  {
    loader: "SUB_SUBS",
    match: {
      content_type: /subrip/
    },
    comment: "Rule for detecting srt subtitles from content type"
  },
  {
    loader: "SUB_SRT",
    match: {
      content_type: /plain/,
      sources: [/\.srt(\?|$)/]
    },
    comment: "Rule for detecting srt subtitles from url"
  },
  {
    loader: "SUB_TTML",
    match: {
      content_type: /ttml/
    },
    comment: "Rule for detecting ttml subtitles"
  }
];
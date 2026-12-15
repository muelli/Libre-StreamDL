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

// Per-site rules (docs/SITERULES.md). A rule is data only: strings and regular expressions, no code.
// Rules ship with the extension. Nothing is fetched from a server.
// src/siterules.ts is different: it maps responses to loaders.

// Vite sets this (wxt.config.ts). It is true only in test builds.
declare const __STREAMDL_TEST__: boolean;

export interface SiteRule {
  /** Short name for logs and tests. */
  id: string;
  /** Page hosts. "example.org" matches example.org and its subdomains. */
  hosts?: string[];
  /** The page path must start with one of these. */
  paths?: string[];
  /** A meta tag of the page, on any host: [name or property, content]. For software that runs on many hosts. */
  meta?: [string, string];
  /** Referer of our media requests: the page URL (default), only the page origin, or none. */
  referer?: "page" | "origin" | "none";
  /** Regular expressions for link URLs that are media, also without a media extension. */
  include?: string[];
  /** Regular expressions for media URLs that are never listed (previews, ads). */
  ignore?: string[];
  /** Title for file names: the first element of `selector`, else the content of meta tag `meta`. `strip` removes text. */
  title?: { selector?: string, meta?: string, strip?: string };
  /**
   * Derivative files of one video. URLs that give the same `key` (its capture groups) are one item with qualities.
   * `label`: its first capture group names the quality.
   */
  group?: { key: string, label?: string };
  /** Most links to media files that the page can list (default DEFAULT_MAX_LINKS). For list pages. */
  maxLinks?: number;
  /**
   * Subtitles that the site gives as WebVTT files in a JSON API (PeerTube). `page`: regular expression for the page URL,
   * its first group is `$1` in `api` (relative to the page). `list`, `url`, `lang`, `label`: paths of the JSON
   * (dots, no code) to the array, the file URL, the language tag and the name of each entry.
   */
  captions?: { page: string, api: string, list: string, url: string, lang: string, label: string };
  /**
   * List pages (channel, playlist, search) that link to video pages. Used only when the user asks (src/listing.ts).
   * `selector`: the links (default "a[href]"). `include`: URL patterns of video pages, also without the generic hints.
   * `exclude`: URL patterns that are never video pages. `title`: where the name of an entry comes from (an element inside
   * the link, an attribute of the link, else the link text). `media`: patterns for the fetched page text; group 1 is a media URL
   * (for JSON in the page). `max`: most entries (default 200).
   */
  links?: { selector?: string, include?: string[], exclude?: string[], title?: { selector?: string, attr?: string }, media?: string[], max?: number };
}

/** A `captions` rule for one page: the absolute API URL and the paths. */
export type CaptionsSpec = Omit<NonNullable<SiteRule["captions"]>, "page">;

export const DEFAULT_MAX_LINKS = 30;

export const SITES: SiteRule[] = [
  {
    id: "commons",
    hosts: ["commons.wikimedia.org", "wikipedia.org"],
    title: { selector: "#firstHeading", strip: "^(File|Datei):|\\.(webm|ogv|ogg|mp4|mpg|mpeg)$" },
    // Transcodes are in /transcoded/x/xy/<file>/<file>.<key>, the original in /x/xy/<file>.
    group: {
      key: "upload\\.wikimedia\\.org/wikipedia/[^/]+/(?:transcoded/)?[0-9a-f]/[0-9a-f]{2}/([^/]+)",
      label: "/[^/]+\\.(?:webm|ogv|ogg|mp4|mpg|mpeg)\\.(\\d+p\\.[a-z0-9]+\\.[a-z0-9]+)$"
    }
  },
  {
    id: "archive.org",
    hosts: ["archive.org"],
    title: { selector: "[itemprop=name]", meta: "og:title", strip: " : .*$" },
    // Derivatives: <name>.mp4, <name>_512kb.mp4, <name>.ia.mp4, <name>.ogv, audio <name>_64kb.mp3, <name>.ogg. Mirrors use /<n>/items/<id>/.
    group: {
      key: "/(?:download|items)/([^/]+)/(?:.*/)?([^/]+?)(?:_\\d+kb|\\.ia|_archive)?\\.(?:mp4|m4v|ogv|webm|mpeg|mpg|avi|mov|mkv|mp3|ogg|opus|flac|m4a)$",
      label: "/([^/]+)$"
    },
    // Download pages (/download/<id>/) list all files of an item.
    maxLinks: 500
  },
  {
    id: "media.ccc.de",
    hosts: ["media.ccc.de"],
    // Recordings: /events/<conf>/<year>/<format>/<name>_<format suffix>.<ext>, also on mirrors.
    group: {
      key: "/events/([^/]+/[^/]+)/[^/]+/([^/]+?)(?:_(?:hd|sd|webm-hd|webm-sd|mp3|opus))?\\.(?:mp4|webm|mp3|opus)$",
      label: "/events/[^/]+/[^/]+/([^/]+)/"
    },
    // The CDN folder lists (/events/<conf>/<year>/<format>/) have one link for each talk.
    maxLinks: 500
  },
  {
    // PeerTube runs on many hosts. Its pages have <meta property="og:platform" content="PeerTube">.
    id: "peertube",
    meta: ["og:platform", "PeerTube"],
    // The P2P loader fetches the fMP4 files of the HLS playlists with ranges. They are never a video of their own.
    ignore: ["/static/streaming-playlists/hls/.*-fragmented\\.mp4$", "/lazy-static/"],
    // Captions are WebVTT files that only the API lists (the HLS playlists have no subtitle renditions).
    captions: {
      page: "/(?:w|videos/watch|videos/embed)/([\\w-]+)", api: "/api/v1/videos/$1/captions",
      list: "data", url: "captionPath", lang: "language.id", label: "language.label"
    }
  }
];

/** Rules for the test pages of tests/test_streamdl.py. Release builds do not have them. */
const TEST_SITES: SiteRule[] = [
  {
    id: "test-sites",
    hosts: ["127.0.0.1"],
    paths: ["/sites/"],
    referer: "origin",
    include: ["/media/stream/\\d+$"],
    ignore: ["/ads/"],
    title: { selector: "h1.video-title", strip: " \\| Test Site$" },
    group: { key: "/vod/([a-z]+)/[^/]+\\.(?:mp4|webm)$", label: "/vod/[a-z]+/([^/]+)\\.(?:mp4|webm)$" },
    maxLinks: 100
  },
  {
    id: "test-listing",
    hosts: ["127.0.0.1"],
    paths: ["/listing/rule"],
    links: { selector: "li.card a.t", include: ["/clip/\\d+$"], exclude: ["/clip/99$"], title: { attr: "data-name" }, media: ["\"file\":\"([^\"]+)\""], max: 5 }
  },
  { id: "test-meta", meta: ["generator", "TestTube"], title: { meta: "og:title", strip: " - TestTube$" } }
];

export const ALL_SITES: SiteRule[] = __STREAMDL_TEST__ ? [...SITES, ...TEST_SITES] : SITES;

function hostMatches(host: string, rule: SiteRule): boolean {
  return !!rule.hosts?.some(h => host === h || host.endsWith("." + h));
}

/**
 * The rule of a page. `metaOf(name)` gives the content of a meta tag of the page, if the caller has the page.
 * The background has no page: it knows the id that the content script found.
 */
export function ruleFor(url: string | undefined, metaOf?: (name: string) => string | undefined, id?: string): SiteRule | undefined {
  if (id) {
    const known = ALL_SITES.find(r => r.id === id);
    if (known)
      return known;
  }
  let u: URL;
  try { u = new URL(url ?? ""); } catch { return undefined; }
  for (const r of ALL_SITES) {
    if (r.hosts && !hostMatches(u.hostname, r))
      continue;
    if (r.paths && !r.paths.some(p => u.pathname.startsWith(p)))
      continue;
    if (r.meta && metaOf?.(r.meta[0])?.trim() !== r.meta[1])
      continue;
    if (!r.hosts && !r.meta)
      continue;
    return r;
  }
  return undefined;
}

/** The captions API of a page by the rule: its absolute URL and the JSON paths. Undefined when the rule or the page does not fit. */
export function captionsFor(rule: SiteRule | undefined, page: string | undefined): CaptionsSpec | undefined {
  if (!rule?.captions || !page)
    return undefined;
  try {
    const { page: re, api, ...paths } = rule.captions;
    const m = new RegExp(re, "i").exec(new URL(page).pathname);
    return m ? { ...paths, api: new URL(api.replace("$1", encodeURIComponent(m[1])), page).href } : undefined;
  } catch {
    return undefined;
  }
}

/** The value at a dotted path of a JSON object ("language.id"). */
export function jsonGet(obj: unknown, path: string): unknown {
  let v: any = obj;
  for (const k of path.split("."))
    v = v?.[k];
  return v;
}

/** The text at a dotted path. Empty when there is none. */
export function jsonPath(obj: unknown, path: string): string {
  const v = jsonGet(obj, path);
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

/** True when one of the patterns matches the URL. A bad pattern never matches. */
export function matchesAny(patterns: string[] | undefined, url: string): boolean {
  return !!patterns?.some(p => {
    try { return new RegExp(p, "i").test(url); } catch { return false; }
  });
}

/** URL without query and fragment. Rules look at the resource, not at signatures or tracking parameters. */
function plain(url: string): string {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
}

/** The group key of a media URL by the rule, or undefined. */
export function groupKey(rule: SiteRule | undefined, url: string): string | undefined {
  if (!rule?.group)
    return undefined;
  try {
    const m = new RegExp(rule.group.key, "i").exec(decodeURI(plain(url)));
    if (!m)
      return undefined;
    return rule.id + ":" + (m.length > 1 ? m.slice(1).join("|") : m[0]).toLowerCase();
  } catch {
    return undefined;
  }
}

/** Name of the quality of a media URL: the rule label, else height and type from the URL, else the file name. */
export function qualityLabel(rule: SiteRule | undefined, url: string): string {
  const path = decodeURI(plain(url));
  if (rule?.group?.label) {
    try {
      const m = new RegExp(rule.group.label, "i").exec(path);
      if (m?.[1])
        return m[1];
    } catch { }
  }
  const file = path.split("/").pop() ?? "";
  const ext = file.match(/\.([a-z0-9]{2,4})$/i)?.[1]?.toUpperCase() ?? "";
  const height = file.match(/(?:^|[^0-9])(\d{3,4})p(?:[^a-z]|$)/i)?.[1];
  return height ? height + "p " + ext : file || ext;
}

/** Applies the title rule: the selector text or the meta content, with `strip` removed. */
export function ruleTitle(rule: SiteRule | undefined, doc: Document): string {
  const t = rule?.title;
  if (!t)
    return "";
  let text = "";
  if (t.selector)
    text = doc.querySelector(t.selector)?.textContent?.trim() ?? "";
  if (!text && t.meta)
    text = doc.querySelector<HTMLMetaElement>(`meta[property="${t.meta}"], meta[name="${t.meta}"]`)?.content?.trim() ?? "";
  if (text && t.strip)
    try { text = text.replace(new RegExp(t.strip, "gi"), "").trim(); } catch { }
  return text.replace(/\s+/g, " ");
}

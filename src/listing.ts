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

// List pages: pages that only link to video pages (channel, playlist, search, gallery).
// collectLinks runs in the content script and only reads the page. parseVideoPage runs in the background on the text of a
// fetched video page. It has no DOM: the background of Chromium has none. Nothing here fetches anything.
import { matchesAny, type SiteRule } from "./sites";

/** Most entries of one list. */
export const MAX_LISTING = 200;
/** Most media URLs that one video page can give. */
const MAX_PAGE_MEDIA = 10;

export interface LinkCandidate {
  url: string;
  title: string;
}

const MEDIA_FILE = /\.(mp4|m4v|webm|mkv|mov|ogv|mp3|m4a|aac|ogg|oga|opus|flac|wav|m3u8|mpd|ts|m4s)$/i;
/** Typical paths and parameters of video pages. */
const VIDEO_PATH = /(^|\/)(watch|videos?|v|vid|embed|clips?|films?|movies?|episodes?|play|shorts|tv)(\/|\.|$)|[?&](v|video|vid|video_id)=|\/[^/?]*video[^/?]*$/i;

function plainUrl(url: string): string {
  return url.split("#")[0];
}

/** The same site: the same host (without www.), or a host of the site rule. */
export function sameSite(a: string, b: string, rule?: SiteRule): boolean {
  try {
    const x = new URL(a).hostname.replace(/^www\./, ""), y = new URL(b).hostname.replace(/^www\./, "");
    if (x === y)
      return true;
    return !!rule?.hosts?.some(h => (x === h || x.endsWith("." + h)) && (y === h || y.endsWith("." + h)));
  } catch {
    return false;
  }
}

function clean(text: string | null | undefined, max = 200): string {
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
}

function titleOf(a: HTMLAnchorElement, rule: SiteRule | undefined): string {
  const spec = rule?.links?.title;
  if (spec?.selector) {
    const t = clean(a.querySelector(spec.selector)?.textContent);
    if (t)
      return t;
  }
  if (spec?.attr) {
    const t = clean(a.getAttribute(spec.attr));
    if (t)
      return t;
  }
  const own = clean(a.getAttribute("title")) || clean(a.querySelector("img[alt]")?.getAttribute("alt")) || clean(a.getAttribute("aria-label")) || clean(a.textContent);
  if (own)
    return own;
  try {
    return decodeURIComponent(new URL(a.href).pathname.split("/").filter(Boolean).pop() ?? "");
  } catch {
    return "";
  }
}

/**
 * Links of this page that look like video pages: the same site, not a media file, not this page, and either a rule
 * pattern, a typical video path, or a thumbnail (an image or video inside the link, outside of navigation).
 */
export function collectLinks(doc: Document, pageUrl: string, rule?: SiteRule): LinkCandidate[] {
  const spec = rule?.links;
  const max = Math.min(spec?.max ?? MAX_LISTING, MAX_LISTING);
  const here = plainUrl(pageUrl);
  const seen = new Set<string>([here]);
  const out: LinkCandidate[] = [];
  let anchors: NodeListOf<HTMLAnchorElement>;
  try {
    anchors = doc.querySelectorAll<HTMLAnchorElement>(spec?.selector || "a[href]");
  } catch {
    return out;
  }
  for (const a of anchors) {
    if (out.length >= max)
      break;
    let u: URL;
    try { u = new URL(a.href); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || MEDIA_FILE.test(u.pathname))
      continue;
    const url = plainUrl(u.href);
    if (seen.has(url) || !sameSite(url, pageUrl, rule) || matchesAny(spec?.exclude, url))
      continue;
    const included = matchesAny(spec?.include, url);
    const hinted = VIDEO_PATH.test(u.pathname + u.search);
    const thumb = !!a.querySelector("img, picture, video") && !a.closest("nav, header, footer, [role=navigation]") && (u.pathname !== "/" || !!u.search);
    if (!included && !hinted && !thumb)
      continue;
    seen.add(url);
    out.push({ url, title: titleOf(a, rule) });
  }
  return out;
}

// ---- the text of a video page ---------------------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

/** An attribute of a tag text. */
function attrOf(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  const v = m ? m[1] ?? m[2] ?? m[3] : undefined;
  return v === undefined ? undefined : decode(v).trim();
}

/** Text from a script string: \/ and & as in JSON. */
function unescapeJson(text: string): string {
  return text.replace(/\\\//g, "/").replace(/\\u0026/gi, "&").replace(/\\u002f/gi, "/");
}

function absolute(url: string, base: string): string | undefined {
  try {
    const u = new URL(url, base);
    return /^https?:$/.test(u.protocol) ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const MEDIA_TYPE = /^(video|audio)\/|mpegurl|dash\+xml/i;
const PAGE_MEDIA = /\.(m3u8|mpd|mp4|m4v|webm|mkv|mov|ogv|mp3|m4a|aac|oga|ogg|opus|flac|wav)$/i;
const TEXT_MEDIA = /https?:(?:\\?\/){2}[^\s"'<>\\)]+?\.(?:m3u8|mpd|mp4|m4v|webm|mp3|m4a)(?:\?[^\s"'<>\\)]*)?(?![A-Za-z0-9_])/gi;

function ldUrls(node: unknown, out: string[], depth = 0) {
  if (!node || typeof node !== "object" || depth > 6)
    return;
  if (Array.isArray(node)) {
    node.forEach(n => ldUrls(n, out, depth + 1));
    return;
  }
  const o = node as Record<string, unknown>;
  if (typeof o.contentUrl === "string")
    out.push(o.contentUrl);
  for (const v of Object.values(o))
    if (v && typeof v === "object")
      ldUrls(v, out, depth + 1);
}

export interface VideoPage {
  title: string;
  media: { url: string, tag: "video" | "audio" }[];
}

/**
 * Media of the text of a video page, in this order: og:video and similar meta tags, <video>, <audio> and <source> tags,
 * JSON-LD contentUrl, the patterns of the site rule, then every media URL in the text (inline JSON, scripts).
 * An og:video without a media type or extension is an embed page and does not count.
 * Pages that need scripts to show their media give nothing, and the caller says so.
 */
export function parseVideoPage(html: string, pageUrl: string, rule?: SiteRule): VideoPage {
  const found: { url: string, tag: "video" | "audio" }[] = [];
  const add = (raw: string | undefined, tag: "video" | "audio") => {
    const url = raw ? absolute(raw, pageUrl) : undefined;
    if (url && !matchesAny(rule?.ignore, url) && !found.some(f => f.url === url) && !/\.(ts|m4s)(\?|$)/i.test(url.split("#")[0]))
      found.push({ url, tag });
  };
  const metas: Record<string, string> = {};
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attrOf(m[0], "property") ?? attrOf(m[0], "name") ?? "").toLowerCase();
    const content = attrOf(m[0], "content");
    if (key && content !== undefined && !(key in metas))
      metas[key] = content;
  }
  const ogType = metas["og:video:type"] ?? "";
  for (const key of ["og:video", "og:video:url", "og:video:secure_url", "twitter:player:stream"]) {
    const u = metas[key] && absolute(metas[key], pageUrl);
    if (u && (PAGE_MEDIA.test(new URL(u).pathname) || MEDIA_TYPE.test(ogType)))
      add(u, "video");
  }
  for (const key of ["og:audio", "og:audio:url", "og:audio:secure_url"])
    if (metas[key])
      add(metas[key], "audio");
  const noScript = html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
  for (const m of noScript.matchAll(/<(video|audio)\b[^>]*>/gi))
    add(attrOf(m[0], "src"), m[1].toLowerCase() as "video" | "audio");
  for (const m of noScript.matchAll(/<source\b[^>]*>/gi)) {
    const src = attrOf(m[0], "src"), type = attrOf(m[0], "type") ?? "";
    if (src && (PAGE_MEDIA.test(src.split(/[?#]/)[0]) || MEDIA_TYPE.test(type)))
      add(src, /^audio\//i.test(type) ? "audio" : "video");
  }
  const ldNames: string[] = [];
  for (const m of html.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const data = JSON.parse(m[1]);
      const urls: string[] = [];
      ldUrls(data, urls);
      urls.forEach(u => add(u, "video"));
      const name = (Array.isArray(data) ? data[0] : data)?.name;
      if (typeof name === "string")
        ldNames.push(name);
    } catch { /* not JSON */ }
  }
  const text = unescapeJson(html);
  for (const p of rule?.links?.media ?? []) {
    try {
      for (const m of text.matchAll(new RegExp(p, "gi")))
        if (m[1])
          add(decode(m[1]), /\.(mp3|m4a|aac|oga|ogg|opus|flac|wav)(\?|$)/i.test(m[1]) ? "audio" : "video");
    } catch { /* a bad pattern gives nothing */ }
  }
  for (const m of text.matchAll(TEXT_MEDIA))
    add(decode(m[0]), /\.(mp3|m4a)(\?|$)/i.test(m[0]) ? "audio" : "video");

  const tm = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(noScript);
  let title = clean(decode(metas[rule?.title?.meta ?? ""] ?? metas["og:title"] ?? metas["twitter:title"] ?? ldNames[0] ?? tm?.[1] ?? ""));
  if (title && rule?.title?.strip)
    try { title = title.replace(new RegExp(rule.title.strip, "gi"), "").trim(); } catch { }
  return { title, media: found.slice(0, MAX_PAGE_MEDIA) };
}

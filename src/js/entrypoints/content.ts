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
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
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

/**
 * Page-side detection in every frame. It reports these items to the background:
 * - <video>/<audio> elements with an http(s) src or <source> children, also with preload="none" or added later.
 * - A media element that plays a blob: URL (MediaSource). Files that scripts fetch on that page are segments.
 * - A media element with MediaKeys (EME, DRM). We mark its streams and do not bypass the DRM.
 * - The title and og:title of the top frame, for file names.
 * - One inline HLS VOD playlist in the page source.
 * - Links to media files (settings: links), at most MAX_LINKS for each page (a site rule can allow more).
 * - The <source> list of one element as one group: the background lists it as one item with qualities.
 * - The page language and the site rule (sites.ts): title, URL patterns.
 * - All of this again after a single-page-app navigation.
 * - On request: does a media element of the old URL still play the same source (a query rewrite, not a new page)?
 * - Thumbnails (settings: thumbnails): a same-origin poster, og:image or twitter:image from the HTTP cache only, else one
 *   frame of the playing video. A tainted canvas, an image that is not in the cache, and a blank picture (one colour,
 *   black, transparent) give none: a frame is tried again later, a few times. No new request.
 * - On request of the popup (streamdl-links): the links of a list page that look like video pages (src/listing.ts).
 *   The script sends them only on that request and fetches nothing.
 * The script only reads. It does not change the page or inject page scripts.
 */
import { DEFAULT_MAX_LINKS, matchesAny, ruleFor, ruleTitle, type SiteRule } from "../../sites";
import { isBlocked, normalizeRules, RULES_KEY } from "../hiderules";
import { collectLinks } from "../../listing";
import { bestTitle } from "../../pagetitle";

export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  runAt: "document_idle",
  main() {
    const reported = new Set<string>();
    let mse = false, drm = false, titleSent = false;
    const metaOf = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"], meta[property="${name}"]`)?.content;
    let rule: SiteRule | undefined = ruleFor(location.href, metaOf);
    let maxLinks = rule?.maxLinks ?? DEFAULT_MAX_LINKS;
    // Group ids of media elements. The frame part keeps the ids of two frames apart.
    const frameId = Math.random().toString(36).slice(2, 8);
    const groups = new WeakMap<Element, string>();
    let groupSeq = 0;
    const MEDIA_LINK = /\.(mp4|m4v|webm|mkv|mov|ogv|mp3|m4a|aac|ogg|oga|opus|flac|wav|m3u8|mpd)$/i;
    let linkCount = 0;
    let linksWanted = false;
    browser.storage.local.get("links").then(v => { linksWanted = v.links !== false; if (linksWanted) soon(); }).catch(() => { });
    let thumbsWanted = false;
    browser.storage.local.get("thumbnails").then(v => { thumbsWanted = v.thumbnails !== false; if (thumbsWanted) soon(); }).catch(() => { });

    // Sites without detection (hiderules.ts): the script sends nothing there.
    // Until the rules are read (off undefined), messages wait in `held`, so that the first scan is not late.
    let off: boolean | undefined;
    const held: any[] = [];
    const topUrl = () => {
      try { return window.top!.location.href; } catch { }
      const a = (location as any).ancestorOrigins;
      return a?.length ? a[a.length - 1] : location.href;
    };
    const post = (m: any) => {
      if (off === undefined)
        held.push(m);
      else if (!off)
        browser.runtime.sendMessage(m).catch(() => { /* extension reloaded */ });
    };
    const send = (m: any) => post({ type: "content-media", ...m });

    /** Values of the title sources, most trusted first: JSON-LD name, meta title, og:title, twitter:title, tab title. */
    function titleSources(): [string, string][] {
      let ld = "";
      for (const sc of document.querySelectorAll('script[type="application/ld+json"]')) {
        try {
          const data = JSON.parse(sc.textContent ?? "");
          const node = [data, ...(Array.isArray(data) ? data : []), ...(Array.isArray(data?.["@graph"]) ? data["@graph"] : [])]
            .find(n => n && typeof n.name === "string" && /VideoObject|AudioObject/.test(String(n["@type"])));
          if (node) { ld = node.name; break; }
        } catch { /* not JSON */ }
      }
      const meta = (n: string) => document.querySelector<HTMLMetaElement>(`meta[name="${n}"], meta[property="${n}"]`)?.content ?? "";
      return [["ld", ld], ["meta", meta("title")], ["og", meta("og:title")], ["twitter", meta("twitter:title")], ["doc", document.title]];
    }
    /** Values of the sources before the last navigation of a single-page app: they can be stale (not updated yet). */
    let staleTitles = new Map<string, string>();
    const siteName = () => document.querySelector<HTMLMetaElement>('meta[property="og:site_name"]')?.content ?? "";
    const bestOfPage = () => bestTitle(titleSources(), staleTitles, location.hostname, siteName());
    let lastInfo = "";

    function pageInfo() {
      if (window !== window.top)
        return {};
      const info = { title: document.title, ogTitle: bestOfPage(), ruleTitle: ruleTitle(rule, document), siteName: siteName(), rule: rule?.id ?? "", lang: document.documentElement.lang || "" };
      lastInfo = info.ogTitle + "\n" + info.ruleTitle;
      return info;
    }

    /** Name of a <source>: its title, label, transcode key or height, with the file type. */
    function labelOf(s: HTMLSourceElement): string {
      const name = s.title || s.getAttribute("label") || s.dataset.transcodekey || s.getAttribute("res") || (s.dataset.height ? s.dataset.height + "p" : "") || s.getAttribute("size") || "";
      const type = (s.type.split(";")[0].split("/")[1] ?? "").replace(/^quicktime$/, "mov").toUpperCase();
      return name && type && !name.toLowerCase().includes(type.toLowerCase()) ? `${name} (${type})` : name || type;
    }

    /** URLs of an element. Two or more <source> are derivatives of one video: they get one group id. */
    function urlsOf(el: HTMLMediaElement): { url: string, group?: string, label?: string }[] {
      const sources = [...el.querySelectorAll("source")].filter(s => s.getAttribute("src"));
      if (sources.length < 2) {
        // The source that the browser selected, else the sources that it can select.
        if (el.currentSrc)
          return [{ url: el.currentSrc }];
        return [...(el.getAttribute("src") ? [el.src] : []), ...sources.map(s => s.src)].map(url => ({ url }));
      }
      if (!groups.has(el))
        groups.set(el, frameId + "-" + (++groupSeq));
      const group = groups.get(el)!;
      // The selected source first: it is the default quality.
      const list = sources.map(s => ({ url: s.src, group, label: labelOf(s) }));
      list.sort((a, b) => Number(b.url === el.currentSrc) - Number(a.url === el.currentSrc));
      return list;
    }

    function scan() {
      const media: { url: string, tag: string, group?: string, label?: string }[] = [];
      if (linksWanted && window === window.top)
        for (const a of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
          if (linkCount >= maxLinks)
            break;
          let path = "";
          try { path = new URL(a.href).pathname; } catch { continue; }
          if (/^https?:/i.test(a.href) && (MEDIA_LINK.test(path) || matchesAny(rule?.include, a.href)) && !matchesAny(rule?.ignore, a.href) && !reported.has(a.href)) {
            reported.add(a.href);
            linkCount++;
            media.push({ url: a.href, tag: "a" });
          }
        }
      let newMse = false, newDrm = false;
      for (const el of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
        const tag = el.localName;
        for (const { url, group, label } of urlsOf(el)) {
          if (url.startsWith("blob:") || url.startsWith("mediasource:")) {
            if (!mse) mse = newMse = true;
          } else if (/^https?:/i.test(url) && !reported.has(url) && !matchesAny(rule?.ignore, url)) {
            reported.add(url);
            media.push({ url, tag, ...(group && { group, label }) });
          }
        }
        try {
          if (!drm && (el as any).mediaKeys)
            drm = newDrm = true;
        } catch { }
      }
      const info = titleSent ? {} : pageInfo();
      if (media.length || newMse || newDrm || !titleSent) {
        titleSent = true;
        send({ media, ...(newMse && { mse: true }), ...(newDrm && { drm: true }), ...info });
      }
      if (thumbsWanted)
        posters();
    }

    // ---- thumbnails ----
    const THUMB_WIDTH = 160, THUMB_MAX = 20 * 1024, POSTER_TRIES = 5;
    /** Elements with a thumbnail sent, or with no thumbnail possible. */
    const posterDone = new WeakSet<Element>(), frameDone = new WeakSet<Element>();
    const posterTries = new WeakMap<Element, number>();
    let ogDone = false;

    /**
     * True for a picture that is no use as a thumbnail: nearly one colour (an empty or placeholder image, a frame that
     * is not painted yet) or nearly black (a black leader). A JPEG has no alpha, so a transparent picture would be
     * black: the canvas is white before the picture is drawn, and an empty picture is then one white colour.
     */
    function blank(c: HTMLCanvasElement): boolean {
      const g = c.getContext("2d")!;
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let sum = 0, sq = 0, n = 0;
      for (let i = 0; i < d.length; i += 4 * 7) {
        const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        sum += l;
        sq += l * l;
        n++;
      }
      const mean = sum / n, sd = Math.sqrt(Math.max(0, sq / n - mean * mean));
      return sd < 4 || (mean < 12 && sd < 10);
    }

    /**
     * A small JPEG data URL, or undefined when there is no usable picture. A cross-origin source taints the canvas:
     * getImageData then throws.
     */
    function jpeg(src: CanvasImageSource, w: number, h: number): string | undefined {
      if (!w || !h)
        return undefined;
      const c = document.createElement("canvas");
      c.width = THUMB_WIDTH;
      c.height = Math.max(1, Math.min(THUMB_WIDTH, Math.round(THUMB_WIDTH * h / w)));
      const g = c.getContext("2d", { willReadFrequently: true })!;
      g.fillStyle = "#fff";
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(src, 0, 0, c.width, c.height);
      if (blank(c))
        return undefined;
      for (const q of [0.7, 0.5, 0.3]) {
        const url = c.toDataURL("image/jpeg", q);
        if (url.length <= THUMB_MAX)
          return url;
      }
      return undefined;
    }

    /**
     * An image that the page loaded, from the HTTP cache. only-if-cached never goes to the network.
     * It needs the same origin. Another origin would also taint the canvas.
     */
    async function cachedImage(src: string): Promise<string | undefined> {
      let u: URL;
      try { u = new URL(src, location.href); } catch { return undefined; }
      if (u.origin !== location.origin)
        return undefined;
      // Firefox does not find the poster of a <video> this way (not the same cache entry). There the frame applies.
      const res = await fetch(u.href, { cache: "only-if-cached", mode: "same-origin", credentials: "same-origin" });
      if (!res.ok)
        return undefined;
      const bmp = await createImageBitmap(await res.blob());
      try {
        return jpeg(bmp, bmp.width, bmp.height);
      } finally {
        bmp.close();
      }
    }

    function sendThumb(el: Element | null, data: string, kind: string) {
      const urls = el ? urlsOf(el as HTMLMediaElement).map(x => x.url).filter(u => /^https?:/i.test(u)) : [];
      post({ type: "content-thumb", urls, data, kind });
    }

    /** Posters (and og:image of the top frame). The poster can still load: a few tries with the scans. */
    function posters() {
      for (const el of document.querySelectorAll<HTMLVideoElement>("video[poster]")) {
        const tries = posterTries.get(el) ?? 0;
        if (posterDone.has(el) || tries >= POSTER_TRIES)
          continue;
        posterTries.set(el, tries + 1);
        cachedImage(el.poster).then(data => {
          if (data && !posterDone.has(el)) {
            posterDone.add(el);
            sendThumb(el, data, "poster");
          }
        }).catch(() => { });
      }
      const og = window === window.top && !ogDone ? [metaOf("og:image"), metaOf("twitter:image")].filter(Boolean) as string[] : [];
      if (og.length) {
        ogDone = true;
        // og:image first, then twitter:image when that gives no usable picture.
        og.reduce((p, u) => p.then(done => done || cachedImage(u).then(data => { if (data) sendThumb(null, data, "page"); return !!data; }).catch(() => false)), Promise.resolve(false));
      }
    }

    // One frame of each playing video. A frame can be black or not painted (a black leader, the first frames of an MSE
    // player, a hidden tab), so a frame is checked (blank) and tried again later, a few times, until one is usable.
    // The frame must have been presented (requestVideoFrameCallback), and the page must be visible.
    const FRAME_TRIES = 24, FRAME_GAP_MS = 700;
    const frameTries = new WeakMap<Element, number>(), frameAt = new WeakMap<Element, number>();
    function tryFrame(ev: Event) {
      const el = ev.target as HTMLVideoElement;
      if (!thumbsWanted || el?.localName !== "video" || frameDone.has(el) || posterDone.has(el) || el.videoWidth === 0 || el.readyState < 2 || document.hidden)
        return;
      const now = Date.now(), tries = frameTries.get(el) ?? 0;
      if (tries >= FRAME_TRIES || now - (frameAt.get(el) ?? 0) < FRAME_GAP_MS)
        return;
      frameAt.set(el, now);
      frameTries.set(el, tries + 1);
      const grab = () => {
        if (frameDone.has(el) || posterDone.has(el) || el.videoWidth === 0)
          return;
        try {
          const data = jpeg(el, el.videoWidth, el.videoHeight);
          if (data) {
            frameDone.add(el);
            sendThumb(el, data, "frame");
          }
        } catch { /* tainted canvas: no thumbnail */ }
      };
      if (typeof el.requestVideoFrameCallback === "function")
        el.requestVideoFrameCallback(grab);
      else
        grab();
    }
    for (const ev of ["timeupdate", "seeked", "playing"])
      document.addEventListener(ev, tryFrame, true);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { timer ??= setTimeout(() => { timer = undefined; scan(); }, 200); };

    new MutationObserver(records => {
      for (const r of records)
        if (r.type === "attributes" || [...r.addedNodes].some(n => n.nodeType === 1 && ((n as Element).matches("video, audio, source") || (n as Element).querySelector?.("video, audio")
          || (linksWanted && ((n as Element).matches("a[href]") || (n as Element).querySelector?.("a[href]")))))) {
          soon();
          return;
        }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src", "href"] });

    // Media events do not bubble, so listen in the capture phase. "encrypted" means EME init data.
    for (const ev of ["loadstart", "loadedmetadata", "play"])
      document.addEventListener(ev, soon, true);
    document.addEventListener("encrypted", () => { if (!drm) { drm = true; send({ drm: true }); } }, true);

    // MediaKeys can attach without an event that we see, so check again for some time.
    let n = 0;
    const iv = setInterval(() => {
      if (++n > 30 || drm) { clearInterval(iv); return; }
      if (document.querySelector("video, audio")) scan();
    }, 2000);

    scan();
    inlinePlaylist();

    const setRules = (raw: any) => {
      const was = off;
      off = isBlocked(normalizeRules(raw), topUrl());
      if (was === undefined)
        held.splice(0).forEach(post);
      // Detection on again: report the page from the start.
      if (was === true && !off) {
        reported.clear();
        linkCount = 0;
        mse = drm = titleSent = false;
        scan();
        inlinePlaylist();
      }
    };
    browser.storage.local.get(RULES_KEY).then(v => setRules(v[RULES_KEY]), () => setRules(undefined));
    browser.storage.onChanged.addListener((c: any, area: string) => {
      if (area === "local" && c[RULES_KEY])
        setRules(c[RULES_KEY].newValue);
      if (area === "local" && c.thumbnails)
        thumbsWanted = c.thumbnails.newValue !== false;
    });

    // A script can set og:title after load.
    if (window === window.top) {
      setTimeout(() => { send(pageInfo()); }, 1500);
      // A player page sets its title late (the tab title, the meta tags). A change is reported at once: the background
      // gives the new title to the items of the tab that the user has not renamed.
      let titleTimer: ReturnType<typeof setTimeout> | undefined;
      new MutationObserver(() => {
        titleTimer ??= setTimeout(() => {
          titleTimer = undefined;
          if (bestOfPage() + "\n" + ruleTitle(rule, document) !== lastInfo)
            send(pageInfo());
        }, 400);
      }).observe(document.head ?? document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["content"] });
    }

    // Single-page app: the URL changes without a new document. The background then removes the old items.
    // After a short time, the script reports the media of the page again, with the new title.
    if (window === window.top) {
      let href = location.href.split("#")[0];
      // Media elements and their sources at the old URL. A query rewrite keeps them, a new page does not.
      let before: [HTMLMediaElement, string][] = [];
      // The src attribute changes at once. currentSrc follows later, and it is the only source of <source> lists.
      const srcOf = (el: HTMLMediaElement) => el.getAttribute("src") ? el.src : el.currentSrc;
      const snapshot = () => [...document.querySelectorAll<HTMLMediaElement>("video, audio")]
        .map(el => [el, srcOf(el)] as [HTMLMediaElement, string]).filter(([, src]) => !!src);
      before = snapshot();
      let lastTitles = titleSources();
      browser.runtime.onMessage.addListener((m: any, _sender: any, reply: (r: any) => void) => {
        if (m?.type === "streamdl-links") {
          reply({ url: location.href, links: off ? [] : collectLinks(document, location.href, ruleFor(location.href, metaOf)) });
          return;
        }
        if (m?.type !== "streamdl-same-media")
          return;
        const plays = ([el, src]: [HTMLMediaElement, string]) => el.isConnected && srcOf(el) === src;
        reply({ same: before.some(plays), gone: before.filter(m => !plays(m)).map(([, src]) => src) });
      });
      setInterval(() => {
        const now = location.href.split("#")[0];
        if (now === href) {
          before = snapshot();
          lastTitles = titleSources();
          return;
        }
        href = now;
        // What the sources had before the URL changed. A source that still has that value did not update yet.
        staleTitles = new Map(lastTitles);
        setTimeout(() => {
          rule = ruleFor(location.href, metaOf);
          maxLinks = rule?.maxLinks ?? DEFAULT_MAX_LINKS;
          reported.clear();
          linkCount = 0;
          mse = drm = false;
          titleSent = false;
          scan();
          before = snapshot();
          setTimeout(() => send(pageInfo()), 1500);
        }, 1000);
      }, 1000);
    }

    // Inline HLS playlist (VOD) in the page source.
    function inlinePlaylist() {
      const match = document.documentElement.innerHTML.match(/#EXTM3U[\s\S]*?#EXT-X-ENDLIST/);
      if (match)
        post({ type: "content-m3u8", data: match[0] });
    }
  }
});

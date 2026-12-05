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
 * under the GNU AGPL v3. StreamDL as a whole is distributed under the GNU Affero
 * General Public License, version 3 or later (see COPYING). The upstream parts of
 * this file remain available under the GNU GPL, version 3 or later (see
 * LICENSES/GPL-3.0-or-later.txt).
 */

/**
 * Page-side detection, in every frame. Reports to the background:
 *  - <video>/<audio> elements with an http(s) src/currentSrc or <source> children (also ones that never load
 *    anything, preload="none"), including elements added or changed later (MutationObserver, media events);
 *  - that a media element plays a blob: URL (MediaSource player: the real stream is a playlist/manifest the
 *    network detection sees; script-fetched files of such a page are its segments);
 *  - that a media element has MediaKeys attached (EME, i.e. DRM): its streams are marked, nothing is worked around;
 *  - the top frame's title and og:title (file names);
 *  - an inline HLS playlist in the page source (VOD only, once);
 *  - links to media files (<a href="....mp4">, settings: links), at most MAX_LINKS per page;
 *  - after a single-page-app navigation (URL changed without a reload) everything again, for the new "page".
 * Read-only: nothing in the page is changed, no page script is injected.
 */
export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  runAt: "document_idle",
  main() {
    const reported = new Set<string>();
    let mse = false, drm = false, titleSent = false;
    const MAX_LINKS = 30;
    const MEDIA_LINK = /\.(mp4|m4v|webm|mkv|mov|ogv|mp3|m4a|aac|ogg|oga|opus|flac|wav|m3u8|mpd)$/i;
    let linkCount = 0;
    let linksWanted = false;
    browser.storage.local.get("links").then(v => { linksWanted = v.links !== false; if (linksWanted) soon(); }).catch(() => { });

    const send = (m: any) => browser.runtime.sendMessage({ type: "content-media", ...m }).catch(() => { /* extension reloaded */ });

    function pageInfo() {
      if (window !== window.top)
        return {};
      const og = document.querySelector<HTMLMetaElement>('meta[property="og:title"], meta[name="og:title"], meta[name="twitter:title"]')?.content?.trim();
      return { title: document.title, ogTitle: og || "" };
    }

    function urlsOf(el: HTMLMediaElement): string[] {
      const out: string[] = [];
      // the source the browser picked; else everything it may pick
      if (el.currentSrc)
        out.push(el.currentSrc);
      else {
        if (el.getAttribute("src"))
          out.push(el.src);
        for (const s of el.querySelectorAll("source"))
          if (s.getAttribute("src"))
            out.push(s.src);
      }
      return out;
    }

    function scan() {
      const media: { url: string, tag: string }[] = [];
      if (linksWanted && window === window.top)
        for (const a of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
          if (linkCount >= MAX_LINKS)
            break;
          let path = "";
          try { path = new URL(a.href).pathname; } catch { continue; }
          if (/^https?:/i.test(a.href) && MEDIA_LINK.test(path) && !reported.has(a.href)) {
            reported.add(a.href);
            linkCount++;
            media.push({ url: a.href, tag: "a" });
          }
        }
      let newMse = false, newDrm = false;
      for (const el of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
        const tag = el.localName;
        for (const url of urlsOf(el)) {
          if (url.startsWith("blob:") || url.startsWith("mediasource:")) {
            if (!mse) mse = newMse = true;
          } else if (/^https?:/i.test(url) && !reported.has(url)) {
            reported.add(url);
            media.push({ url, tag });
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
    }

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

    // media events do not bubble: listen in the capture phase. "encrypted" = EME init data in the stream.
    for (const ev of ["loadstart", "loadedmetadata", "play"])
      document.addEventListener(ev, soon, true);
    document.addEventListener("encrypted", () => { if (!drm) { drm = true; send({ drm: true }); } }, true);

    // MediaKeys can be attached without any event we could see: look again for a while
    let n = 0;
    const iv = setInterval(() => {
      if (++n > 30 || drm) { clearInterval(iv); return; }
      if (document.querySelector("video, audio")) scan();
    }, 2000);

    scan();

    // the og:title may be set by script after load
    if (window === window.top)
      setTimeout(() => { send(pageInfo()); }, 1500);

    // Single-page app: the URL changes without a new document. The background drops the old page's items when the
    // tab reports the new URL; a moment later everything still in the page is reported again, with the new title.
    if (window === window.top) {
      let href = location.href.split("#")[0];
      setInterval(() => {
        const now = location.href.split("#")[0];
        if (now === href)
          return;
        href = now;
        setTimeout(() => {
          reported.clear();
          linkCount = 0;
          mse = drm = false;
          titleSent = false;
          scan();
          setTimeout(() => send(pageInfo()), 1500);
        }, 1000);
      }, 1000);
    }

    // inline HLS playlist (VOD) in the page source
    const match = document.documentElement.innerHTML.match(/#EXTM3U[\s\S]*?#EXT-X-ENDLIST/);
    if (match)
      browser.runtime.sendMessage({ type: "content-m3u8", data: match[0] }).catch(() => { });
  }
});

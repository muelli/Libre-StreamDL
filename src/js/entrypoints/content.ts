/**
 * Copyright (C) 2026 Hari Saksena <antiquete@proton.me>
 * Copyright (C) 2026 Tobias Mueller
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

/**
 * Page-side detection, in every frame. Reports to the background:
 *  - <video>/<audio> elements with an http(s) src/currentSrc or <source> children (also ones that never load
 *    anything, preload="none"), including elements added or changed later (MutationObserver, media events);
 *  - that a media element plays a blob: URL (MediaSource player: the real stream is a playlist/manifest the
 *    network detection sees; script-fetched files of such a page are its segments);
 *  - that a media element has MediaKeys attached (EME, i.e. DRM): its streams are marked, nothing is worked around;
 *  - the top frame's title and og:title (file names);
 *  - an inline HLS playlist in the page source (VOD only, once).
 * Read-only: nothing in the page is changed, no page script is injected.
 */
export default defineContentScript({
  matches: ["<all_urls>"],
  allFrames: true,
  runAt: "document_idle",
  main() {
    const reported = new Set<string>();
    let mse = false, drm = false, titleSent = false;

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
        if (r.type === "attributes" || [...r.addedNodes].some(n => n.nodeType === 1 && ((n as Element).matches("video, audio, source") || (n as Element).querySelector?.("video, audio")))) {
          soon();
          return;
        }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });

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

    // inline HLS playlist (VOD) in the page source
    const match = document.documentElement.innerHTML.match(/#EXTM3U[\s\S]*?#EXT-X-ENDLIST/);
    if (match)
      browser.runtime.sendMessage({ type: "content-m3u8", data: match[0] }).catch(() => { });
  }
});

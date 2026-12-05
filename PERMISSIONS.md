# Permissions

What the Firefox build (`.output/firefox-mv2/manifest.json`) asks for, and why. Checked against the code on
2026-12-05 (`grep -rn "browser\.\|chrome\." src`); each one is needed by a feature, nothing is requested "for later".

| Permission | Shown to the user as | Used for | Where |
|---|---|---|---|
| `webRequest` | (part of the host permission below) | Seeing which media files, playlists (`.m3u8`) and manifests (`.mpd`) a page loads: the request/response headers (URL, Content-Type, Content-Length, Referer) are read, nothing is blocked or changed (no `webRequestBlocking`). Also how a new page in a tab is noticed (`main_frame` request), which clears that tab's list. | `src/js/entrypoints/background.ts` (`onBeforeRequest`, `onBeforeSendHeaders`, `onHeadersReceived`, `onResponseStarted`, `onErrorOccurred`) |
| `<all_urls>` (host permission) | "Access your data for all websites" | 1. `webRequest` events for media on any site. 2. The content script (all frames, read-only) that finds `<video>`/`<audio>`/`<source>` elements and media links, and reads the page title / `og:title` for file names. 3. Fetching the playlists, segments and files the user downloads from the media servers, cross-origin, from the background page. 4. Reading `title`/`url` of the tab a media request came from (file name, Referer fallback), which host permissions allow without the `tabs` permission. Video sites are not known in advance, so a narrower pattern is not possible. | `background.ts`, `content.ts`, `common.ts` (`safeFetch`), loaders |
| `downloads` | "Download files and read and modify the browser's download history" | Saving the finished file (`downloads.download`), waiting until the browser has written it (`downloads.onChanged`, `downloads.search`), "Show file" in the popup and the history (`downloads.show`, `downloads.search` to check the file is still there), "Open" in the history on Firefox (`downloads.open`; Chromium would need the extra `downloads.open` permission, so Chromium has no "Open"). | `background.ts` (`saveBlob`), `popup/index.ts` |
| `storage` | (no prompt) | Settings from the options page in `storage.local` (folder, file name template, parallel downloads, minimum size, theme, ...); the download history (at most 200 entries, can be switched off) and the list of running downloads for the recovery after a restart (PRIVACY.md). | `settings.ts`, `history.ts`, `options/main.ts`, `popup/index.ts`, `content.ts` |

Removed in 0.1.0: `tabs` (only `tab.title`/`tab.url` of web pages were read; the host permission already grants that,
and `tabs.query`/`tabs.create`/`tabs.onUpdated` need no permission). Upstream also had `notifications` at one point
(removed upstream before this fork).

Not requested: `webRequestBlocking`, `cookies`, `history`, `webNavigation`, `scripting`, `clipboardWrite` (the popup
copies a URL on a click, which needs no permission), `unlimitedStorage`, `nativeMessaging`.

Chromium build only (not part of the AMO upload): `offscreen` (the download engine runs in an offscreen document,
since MV3 service workers have no `Worker`/Blob URLs), `declarativeNetRequest` + `declarativeNetRequestWithHostAccess`
(session rules that set Referer/Origin on the extension's own requests to the media host; Firefox sends the
`referrer` given to `fetch` itself).

`data_collection_permissions: { required: ["none"] }`: the extension collects and transmits no data (see PRIVACY.md).

## Manifest version: why MV2 for Firefox

AMO accepts both MV2 and MV3 and has announced no end for MV2. The Firefox build is MV2 with a persistent background
page because the download engine lives there: the list of found media, running downloads, their Workers (4 parallel
segment fetchers writing to OPFS with sync access handles), the remux to MP4 (mediabunny) and the save step can run for
an hour or more and keep all state in memory.

Firefox MV3 would also work in principle: it keeps background *scripts* (event page, not a service worker), so Workers,
`fetch` and OPFS are available. But an MV3 event page is non-persistent and Firefox suspends it when idle; running
fetches and Workers do not reliably keep it alive, and the state (detections per tab, queue, progress) would have to be
persisted and a download resumed after a suspend. The recovery that exists now (ROADMAP 5) only shows a cut download
as "Interrupted" with Retry; resuming it from stored data is not done. MV3 also turns host permissions into optional grants the user can withdraw at any
time, so detection would need a "grant access" flow. Until then MV2 is the safer choice; the Chromium build is MV3.

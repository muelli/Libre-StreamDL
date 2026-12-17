# Permissions

What the Firefox build (`.output/firefox-mv2/manifest.json`) asks for, and why. The Firefox MV3 build
(`.output/firefox-mv3/manifest.json`) asks for the same, plus `alarms` (table below). Checked against the code on
2026-12-08 (`grep -rn "browser\.\|chrome\." src`); each one is needed by a feature, nothing is requested "for later".

| Permission | Shown to the user as | Used for | Where |
|---|---|---|---|
| `webRequest` | (part of the host permission below) | Seeing which media files, playlists (`.m3u8`) and manifests (`.mpd`) a page loads: the request/response headers (URL, Content-Type, Content-Length, Referer) are read, nothing is blocked or changed (no `webRequestBlocking`). Also how a new page in a tab is noticed (`main_frame` request), which clears that tab's list. | `src/js/entrypoints/background.ts` (`onBeforeRequest`, `onBeforeSendHeaders`, `onHeadersReceived`, `onResponseStarted`, `onErrorOccurred`) |
| `<all_urls>` (host permission) | "Access your data for all websites" | 1. `webRequest` events for media on any site. 2. The content script (all frames, read-only) that finds `<video>`/`<audio>`/`<source>` elements and media links, and reads the page title / `og:title` for file names. 3. Fetching the playlists, segments and files the user downloads from the media servers, cross-origin, from the background page. 4. Reading `title`/`url` of the tab a media request came from (file name, Referer fallback), which host permissions allow without the `tabs` permission. Video sites are not known in advance, so a narrower pattern is not possible. | `background.ts`, `content.ts`, `common.ts` (`safeFetch`), loaders |
| `downloads` | "Download files and read and modify the browser's download history" | Saving the finished file (`downloads.download`), waiting until the browser has written it (`downloads.onChanged`, `downloads.search`), "Show file" in the popup and the history (`downloads.show`, `downloads.search` to check the file is still there). "Open" in the history shows only where `downloads.open` exists; Firefox and Chromium need the extra `downloads.open` permission for it, which we do not ask for. Firefox for Android has no downloads API: a "Save file" page with a link saves the file instead (docs/ANDROID.md), no permission needed. | `background.ts` (`saveBlob`), `popup/index.ts` |
| `contextMenus` | (no prompt) | The entries "Download this video with Segmentum" (on `<video>`, `<audio>` and links), "Download all videos on this page" and "Open Segmentum list" (also on the toolbar button) in the browser's context menu (`contextMenus.create`, `removeAll`, `onClicked`). The menu gives the element or link URL (`srcUrl`, `linkUrl`) and the page URL of the click; nothing is read from the page. It is the only way to put entries into the context menu; the setting "Show Segmentum in the context menu" removes them. Added for Video DownloadHelper parity (2026-12-08). | `background.ts` (`setupMenus`, `onMenu`) |
| `storage` | (no prompt) | Settings from the options page in `storage.local` (folder, file name template, parallel downloads, minimum size, theme, ...); the download history (at most 200 entries, can be switched off) and the list of running downloads with their complete segments for the resume after a restart (PRIVACY.md). | `settings.ts`, `history.ts`, `options/main.ts`, `popup/index.ts`, `content.ts` |

| `alarms` | (no prompt) | Firefox MV3 build only (`.output/firefox-mv3`, not in the MV2 build). Firefox stops the event page when it is idle. While a download runs or waits to continue, the alarm `streamdl-wake` (every minute) starts the page again if it stopped, and the start continues the download. The alarm is removed when nothing is left (`alarms.create`, `get`, `clear`, `onAlarm`). | `src/js/eventpage.ts` |

List pages ("Videos on this page"): no new permission. The content script reads the links of the page and gives them to
the background only when the popup asks (a message of the popup). The background then fetches a page only after a
click of the user on "Find video" (that page) or "Find all videos" (the pages of the list that are not done). These
are the only fetches of this function: (1) `GET <link URL>` of a link that the page itself shows, of the same site as the
page (same host without `www.`, or a host of the site rule), at most 2 at the same time, with the cookies of the browser
(`credentials: "include"`, as `safeFetch`), at most 2 MB read, 20 s limit; a link to another site, or a redirect to
another site, is not read. (2) Then the same requests as for any found item, only when you start the download. The
background refuses a URL that is not in the list of the tab. Without a click on one of these two buttons there is no
fetch: opening the popup only reads the page that you look at. The host permission `<all_urls>` allows the fetch;
`src/listing.ts`, `background.ts` (`listingResolve`).

List pages in a background tab: no new permission. When the text of a linked page has no media, the background calls
`tabs.create({ url, active: false })` for that link (the same site, the same click as above), and `tabs.remove` for it
15 s later at the latest. Both calls need no permission (`tabs` is only needed to read `url`/`title` of any tab, and the
host permission `<all_urls>` already gives that). One such tab exists at a time. The tab is not active, so it does not take
the focus of the user. Only the normal detection (`webRequest`, content script) reads it; its media become items of the
tab of the list page. The option "Open list page links in a background tab when needed" switches this off.
`background.ts` (`hiddenResolve`).

Removed in 0.1.0: `tabs` (only `tab.title`/`tab.url` of web pages were read; the host permission already grants that,
and `tabs.query`/`tabs.create`/`tabs.onUpdated` need no permission). Upstream also had `notifications` at one point
(removed upstream before this fork).

No permission needed: the keyboard shortcuts (manifest `commands`, `commands.onCommand`, `commands.getAll`), the
quick download (`browserAction.setPopup`/`onClicked`/`openPopup` for each tab) and the small list window
(`windows.create` with an extension page). A notification when a download completes would need `notifications`; it is
not done.

Not requested: `webRequestBlocking`, `cookies`, `history`, `webNavigation`, `scripting`, `notifications`, `menus` (Firefox name; `contextMenus` works in Firefox and Chromium), `clipboardWrite` (the popup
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

Firefox MV3 works too and is built as an extra target (`pnpm zip:firefox-mv3`, PORTING.md "Firefox MV3 build"): it keeps
background *scripts* (an event page, not a service worker), so Workers, `fetch` and OPFS are available. Firefox stops an
event page when it is idle, so this build stores the found items in `storage.session`, keeps the page alive while a
download runs (an extension API call every 10 s), and sets an alarm that starts the page again if it stopped anyway;
the start continues the downloads that ran, from their kept segments. MV3 also makes the host permission one that the
user can withdraw at any time (about:addons); the popup then shows a button that asks for it again
(`permissions.request`, no extra permission needed for that). MV2 stays the release because it needs none of this and
AMO has announced no end for it.

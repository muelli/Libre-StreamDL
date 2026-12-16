# Privacy policy

StreamDL (this fork, version 0.1.0 and later) collects no data, has no telemetry, no analytics, no crash reporting,
no accounts, no ads and no server of its own. Nothing about you, your browsing or your downloads leaves your computer
through the extension except the requests to the websites' own media servers listed below.

The manifest declares `data_collection_permissions: { required: ["none"] }`.

## What stays on your computer

- **Settings** (options page) in the extension's `storage.local`.
- **Hide rules and sites without detection** (options page, popup eye button, imported files) in `storage.local`
  under their own key. They stay in this browser: no list is fetched or sent anywhere, the shipped "ads and trackers"
  list is part of the extension. Export writes them to a file in your download folder only when you click "Export".
- **The list of found media** per tab and a short trace log: in memory only, gone when the browser (or the extension)
  restarts.
- **Download history** (option "Keep a download history", on by default): for each finished, failed or cancelled
  download the page title, media URL, page URL, date, size, output file name, state, error text and the browser's
  download id, in the extension's `storage.local`. At most 200 entries; the oldest go first. It never leaves the
  browser. You can remove one entry or clear all in the popup ("History"); switching the option off deletes it.
  Removing the extension deletes it too.
- **Running downloads** (URL, page URL, tab, file name, chosen tracks, the list of complete segments with their sizes,
  the name of the temporary folder, and for a plain file its `ETag`/`Last-Modified`) in `storage.local` while they
  run, so that a download cut by a browser or extension restart shows as "Interrupted, can resume" instead of
  vanishing. The entry goes when the download ends or is removed.
- **Temporary download files** (segments, MP4 pieces) in the extension's private origin storage (OPFS); deleted when a
  download completes, is cancelled, fails or is removed.
- **Kept partial downloads**: the temporary files of a download cut by a restart stay in OPFS, so that "Resume"
  continues it. They stay only on your computer and are deleted when you resume and finish, cancel or remove the
  download, after 7 days, when they need more than 2 GB together (the oldest first; both limits are options), or at
  once with "Delete kept partial downloads" on the options page.
- **Thumbnails** (option "Show thumbnails", on by default): a small JPEG for each found item, in memory only, never
  written to `storage.local` or the history; gone with the item. It is made from the video poster or `og:image` only
  when the page has already loaded it (read from the browser cache, no request), else from one frame of the playing
  video.
- **Previews**: the MP4 of a preview is made in memory and played from a Blob URL that is revoked when the preview or
  the popup closes. No temporary file is written.
- **Downloaded files** in your download folder, through the browser's download manager (they appear in the browser's
  download history like any other download).

## Network requests the extension makes

The extension contacts no host of its own choosing: no update server, no "phone home", no remote code, no fonts or
images from the web (the old upstream popup loaded a ko-fi image on every open; that is gone). Per-site rules
(`src/sites.ts`) ship with the extension and are never fetched. Every request goes to a URL that the page you visit
has itself referenced or loaded, or to an address that you typed in "Download from URL" or right-clicked:

| Request | When | To whom |
|---|---|---|
| Re-reading a playlist/manifest the page loaded (`.m3u8` master and its variant playlists, `.mpd`, DASH `sidx` index range) to list qualities, audio tracks and subtitles | automatically, when the page loads such a playlist | the same media server the page used |
| `HEAD` request for the size of a media file found in the page (`<video>`, `<source>`, `<a href="...mp4">`) when the size is not yet known (small files are not listed) | automatically, for media referenced by the page | the server of that media URL |
| Segments, keys (`EXT-X-KEY` AES-128 key URLs from the playlist), subtitles, whole files | only when you start a download (Download / Download all / Retry / Resume) | the media server(s) named in the playlist/manifest |
| Preview: the first segment of the chosen quality (DASH: init and first segment; a file: its first 2 MB with a Range request), and its AES-128 key | only when you click "Preview"; stopped when you close the preview or the popup | the media server named in the playlist/manifest |
| Live playlists re-read every few seconds | only while you record a live stream | the media server |
| List pages: a `GET` of a page that a link of the current page points to (same site, at most 2 MB, 2 at a time) to look for media in its text | only when you click "Find video" (that page) or "Find all videos" (the pages of the list); never when the popup opens or the page loads | the site of the page you look at, with the browser's cookies |
| List pages, background tab: the page of a link opens in a background tab (it loads like a normal page: its scripts, images and trackers run, with the cookies of the browser) when its text shows no media, for at most 15 s, then the tab closes. Option "Open list page links in a background tab when needed" (default on) | only after you click "Find video", "Find all videos" or "Find and download all"; never when the popup opens or the page loads | the site of the page you look at, and what that page loads |
| "Download from URL": a `HEAD` request (else the first byte) for the type of an address without a media extension, then the same requests as above | only for the http/https addresses that you type or paste, or the link or element that you right-click with "Download this video with StreamDL" when the page has no item for it | the server of that address, with the Referer that you give (or none; from the context menu: the page) |

These requests carry the page as `Referer` (as the page's own player would) and the browser's cookies for that media
host (`credentials: "include"`), so that downloads work where the page requires a login. The extension does not read,
store or send cookies itself.

The content script runs in every page and frame but only reads: media elements, media links (at most 30 per page,
more on the list pages of a site rule), the page title, `og:title`/`twitter:title`, the page language and the title
element of a site rule. It injects nothing and changes nothing. It reports these to the
extension's own background page, nowhere else.

"Copy URL" writes a media URL to the clipboard only when you click it; "Open URL" opens it in a new tab when you click it.

## How this was checked

- `grep -rn "fetch(\|XMLHttpRequest\|sendBeacon\|WebSocket\|EventSource" src`: every `fetch` goes through `safeFetch`
  (`src/js/common.ts`) with a URL taken from a playlist/manifest/page, called from the loaders and the size check.
- The built extension (`.output/firefox-mv2`) contains no URL that is fetched: the `http(s)://` strings in it are licence
  texts, comments, XML namespaces and an example in the options page.
- The test harness (`tests/test_streamdl.py`, `tests/test_firefox.py`) serves all fixtures from `127.0.0.1`.

## Contact

Contact and issue tracker of this fork: https://github.com/muelli/Libre-StreamDL/issues

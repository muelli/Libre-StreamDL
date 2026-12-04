# Porting notes: StreamDL as a free alternative to Video DownloadHelper (Chromium MV3)

Base: StreamDL (GPL-3.0-or-later). Clean-room work; nothing taken from Video DownloadHelper. No DRM handling was
added or extended (the `ENC1_*` / abysscdn rules are untouched).

## What changed

- **`background.ts` crashed on every request** (missing `import { Log }`), so nothing was detected in Chromium. Fixed.
- **Engine moved out of the service worker.** MV3 service workers have no `Worker` and no Blob URLs. The download
  engine (`src/js/engine/Engine.ts`, loaders, `SegmentWorker`, mediabunny) now runs in an offscreen document
  (`src/js/entrypoints/offscreen`). The service worker only detects responses, forwards them, relays popup <-> engine
  and does what only it can: `chrome.downloads`, `declarativeNetRequest`, tab titles. State survives service-worker
  restarts because it lives in the offscreen document. On Firefox the same `Engine` runs inside the background page
  (`import.meta.env.CHROME` selects the path); `wxt build -b firefox` compiles, but the Firefox path is **not tested**.
- **"Failed to fetch" cause**: Chromium rejects a cross-origin `fetch(..., {referrer})`, and the extension's own
  requests carried no Referer/Origin, so CDNs that check them answered 403. Now `declarativeNetRequest` session rules
  set Referer and Origin for the extension's own requests to the media host (`setReferer` in `background.ts`).
  Chromium also hides `Referer` from `webRequest` unless `extraHeaders` is requested (it was always `undefined`);
  fixed, with the tab URL as fallback.
- **HLS grouping** (`loaders/m3u8.ts`): one item per master playlist. Video layers are the qualities (default: best);
  audio comes from `EXT-X-MEDIA` renditions and from audio-only `STREAM-INF` layers (CODECS without video, or
  `.aac`-like segments), plus a trailing "None". Variant playlists, segments and `EXT-X-MAP` init files are claimed
  by the item and no longer listed (`Engine.claimed`; detections are processed one at a time so a master claims its
  variants first). The extension's own requests are ignored by the detector. `EXT-X-MAP` (fMP4) is supported.
- **Output**: HLS is always remuxed to MP4 with mediabunny (video + chosen audio track, `fastStart: in-memory`);
  before, a lone `.ts` stream was saved as a `.ts` named `.mp4`. A download is COMPLETED only once the browser has
  finished writing the file.
- `siterules.ts`: the `.m3u8` URL rule never matched (`\\.` in a regex literal); fixed, and anchored to the path.
- HLS audio segments (`.aac`/`.mp3`) start with an ID3 timestamp tag each; concatenated, the demuxer stopped after the
  first segment (audio 6 s of 2082 s on the real lecture). The tags are stripped before remuxing; the test fixtures carry them too.
- Fixed popup: audio track list was not refreshed after fetch; `downloadCompleted` fell through to `downloadFailed`.
- Plain files take their name from the URL when there is no Content-Disposition.
- Trace log is always on (`globalThis.__streamdlLogs`, ring buffer); control API `globalThis.__streamdl` (api 2, async,
  see the end of `background.ts`) is reachable with Playwright `worker.evaluate`.

## Build and test

```bash
./build-chrome.sh                 # pnpm via corepack (pinned to 10), builds .output/chrome-mv3, copies to ../streamdl-build
../test_streamdl.py               # uv script: fixtures with ffmpeg, local servers, Chromium headless=new, asserts, exit status
../test_streamdl.py --headed      # same with a visible window
```
`test_streamdl.py` needs ffmpeg/ffprobe and the Playwright Chromium; it uses a throw-away profile (so no stale cached
service worker; `probe_streamdl.py` deletes `<profile>/Service Worker` for that reason). Fixtures (~1.2 MB) are cached in
`../streamdl-fixtures`. No Xvfb needed (`xvfb-run` is not installed here).

What the harness asserts: page and media on different origins, media origin answers 403 unless the page is the Referer;
akamai-like master (video-only `.ts` layer + audio-only ADTS `.aac` layer), standard fMP4 master with two qualities +
`EXT-X-MEDIA` audio, the same master under a second name, a plain MP4, a WebVTT file. Exactly five items are listed;
qualities/audio tracks and defaults; popup shows them; a download is started by a click in the popup and the others via
the API; each output is checked with `ffprobe` (streams, height, duration, A/V start offset) and
`ffmpeg -v error -f null -`; quality selection (low quality gives 90p); no ERROR line in the trace; no 403 at the media origin.

## Big downloads (checkpoint, ROADMAP step 1 not finished)

- Segments are written to a scratch folder in OPFS by `SegmentWorker` (ID3 stripped while writing); remux reads them
  through a mediabunny `CustomSource` and writes the MP4 in chunks to OPFS; the finished file goes to `chrome.downloads`
  via a blob URL of the OPFS `File`. Scratch is deleted after completion/stop/failure/remove and stale scratch at start.
- Measured on a ~280 MB, 40-segment 720p fixture (anon memory of the Chromium tree): old code +1412 MB, now +240-260 MB.
  **Still not flat**: growth is about 0.5 per output byte at larger sizes; cause not isolated (extension renderer, partly
  live memory). The harness prints this and reports it as KNOWN; `--strict-memory` makes it fail (target: < 40% of output).
- Behaviour changes: the MP4's index (`moov`) is now at the end (`fastStart: false`); pause/resume no longer duplicates a
  segment; "stop" reports stopped even if nothing was saved.
- Not tested: pause/resume/remove on the new path; Firefox at runtime (OPFS + sync access handle in a background-page
  Worker, StreamTarget onto an OPFS writable, downloading an OPFS File). The Firefox build compiles.
- Next: fetch-only spike (large fetches in a worker, with and without writes) to split download from remux memory.

## Licensing

Target licence is AGPL-3.0-or-later; StreamDL is GPL-3.0-or-later (compatible). Headers are not changed yet; relicense in one pass.
Code from the former free (CC0) Video DownloadHelper repository may be reused with a provenance comment; nothing has been taken so far.

## Still missing compared to a full VDH replacement

- DASH `.mpd` (rule exists, no loader: `VIDEO_DASH_XML` falls back to the base `Loader`), Vimeo JSON-DASH (loader exists, untested here).
- HLS: encryption (AES-128 `EXT-X-KEY` is not decrypted), live playlists (downloads what is listed), `EXT-X-MEDIA` subtitle renditions,
  discontinuities, a real progress/bytes estimate (progress is by segment count).
- Subtitle handling beyond saving the file as is (no conversion, no embedding, no pairing with a video).
- Per-site rules, page-embedded stream sniffing beyond the `content-m3u8` inline playlist, blob/MSE sources.
- Whole file is assembled in memory (a long video means a big Blob); no streaming to disk.
- Only the default tab-title-based file names; no templates. Referer rules are per media host and persist until the
  browser session ends; custom headers (Cookies other than the browser's, Authorization) are not replayed.
- Firefox path untested; service-worker restart (state lives in the offscreen document, but it was not exercised);
  the real lecture page was downloaded once by hand with `probe_streamdl.py --hold 330 --try-download 0 <url>`: 720p,
  2082.78 s video and audio, decodes without errors, sound present at 60/1000/2000 s (lip-sync and playback not checked by ear).

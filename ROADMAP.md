# Roadmap

Goal: a free (GPL) stand-in for Video DownloadHelper, Chromium first. Each step ends with a case in `../test_streamdl.py`
that passes unattended; a step is not done before that.

## 1. Big downloads (do first: it can make a download fail today)
- Stream the output to disk instead of holding the whole video in a Blob (about 1 GB for a 35 min 720p lecture).
  Options: File System Access API from the offscreen document, or fragmented MP4 written in chunks; decide with a spike.
- Test: a generated 1-2 GB fixture is out of budget, so assert peak memory of the offscreen document stays flat on a
  few hundred MB of synthetic segments.

## 2. DASH (`.mpd`)
- [x] `VIDEO_DASH_XML` loader (`loaders/mpd.ts`): SegmentTemplate/SegmentTimeline/SegmentList/SegmentBase/BaseURL, multiple
  Periods, video and audio adaptation sets as tracks, same quality/audio choice as HLS; ContentProtection marked, not
  downloaded. Fixtures (ffmpeg `-f dash`) in `../test_streamdl.py` (dash*), `../test_firefox.py --fmt dash|dashsb`. (2026-12-04)
- [ ] Check the existing Vimeo JSON-DASH loader with a fixture too (currently untested).
- [ ] DASH subtitles (text AdaptationSets are skipped), live (`type="dynamic"`, refused).

## 3. HLS completeness
- [x] Live and event playlists (poll until ENDLIST or stop, 4 h cap), `EXT-X-DISCONTINUITY`. (2026-12-04)
- [x] `EXT-X-MEDIA` subtitle renditions offered as `.vtt` (segmented WebVTT merged, X-TIMESTAMP-MAP applied). (2026-12-04)
- [ ] Optional embedding of subtitles into the MP4.
- [x] AES-128 with `EXT-X-KEY` only where the key is an ordinary URL in the playlist; SAMPLE-AES/DRM key formats marked and
  refused, nothing DRM-related. `EXT-X-BYTERANGE`/`EXT-X-MAP` byte ranges, audio-group naming/defaults, quality names.
  Fixtures in `../test_streamdl.py` (aes, aesiv, sampleaes, brts, brfmp4, disc, hlssubs, live), `../test_firefox.py --fmt aes`. (2026-12-04)
- [x] Progress in bytes/time, not only segment counts (size estimate, speed, time left, media time). (2026-12-04)
- [ ] Live A+V alignment by `EXT-X-PROGRAM-DATE-TIME`; LL-HLS.

## 4. Detection beyond network requests
- [x] Content script in all frames: `<video>`/`<audio>` src/currentSrc and `<source>` (also preload="none", inserted
  later, in iframes), reported with the frame as Referer. Blob/MSE players: the blob is never listed, script-fetched
  files of such a page are treated as segments and hidden. Direct media files also by extension (octet-stream), size from
  Content-Length/Content-Range, files under 64 KiB dropped (`minFileSize`), one item per resource and tab. List per tab:
  badge count, cleared on navigation (items not downloaded), popup opens on the current tab's items. File names from
  og:title, else the tab title. EME (MediaKeys attached) marks the page's streams "DRM" (marked only).
  `content-m3u8` uses the sending tab (was: the active tab). Tests: `../test_streamdl.py` (det_*), `../test_firefox.py --fmt detect`. (2026-12-04)
- [x] SPA navigations (pushState) clear and refresh the tab's list; `<a href>` links to media files. (2026-12-04)
- [ ] Inline manifests beyond a VOD `#EXTM3U` in the page source (JSON player configs, data: URLs).
- [ ] Per-site rules (`src/siterules.ts`): headers, URL patterns, title extraction. Keep rules declarative.

## 5. Usability
- [x] Parallel downloads (queue with a limit), file-name templates, folder inside the download folder / ask where to save
  (options page). (2026-12-04)
- [x] Popup: per-tab list, chosen quality/audio/subtitles in the item, size/duration, DRM/LIVE tags, errors with the cause
  and Retry, rename, copy/open URL, download all, clear; pause/resume/cancel/remove tested on the OPFS path (scratch
  removed, no request left running). Light/dark from the system, en/de strings. Tests: `../test_streamdl.py` (control,
  errors, popup, options, spa), `../test_firefox.py --fmt control`. (2026-12-04)
- [ ] History that survives restarts.
- [ ] Recovery after a service-worker restart (state lives in the offscreen document; add a test that kills the worker).

## 6. Other browsers and release
- Firefox build tested with the same harness (needs a Firefox driver); the code path already exists but never ran.
- Reproducible build, README, licence headers check, packaging (Chrome zip, AMO).

## Out of scope
- Anything that works around DRM or content protection.

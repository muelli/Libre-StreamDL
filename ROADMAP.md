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
- [ ] Progress in bytes/time, not only segment counts.
- [ ] Live A+V alignment by `EXT-X-PROGRAM-DATE-TIME`; LL-HLS.

## 4. Detection beyond network requests
- Blob/MSE sources and inline manifests; make the `content-m3u8` content script robust.
- Per-site rules (`src/siterules.ts`): headers, URL patterns, title extraction. Keep rules declarative.

## 5. Usability
- Parallel downloads (queue with a limit), history that survives restarts, file-name templates, choose folder.
- Popup: show the chosen quality/audio in the item, clearer errors than a red state.
- Recovery after a service-worker restart (state lives in the offscreen document; add a test that kills the worker).

## 6. Other browsers and release
- Firefox build tested with the same harness (needs a Firefox driver); the code path already exists but never ran.
- Reproducible build, README, licence headers check, packaging (Chrome zip, AMO).

## Out of scope
- Anything that works around DRM or content protection.

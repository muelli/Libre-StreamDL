# StreamDL on real sites

Run on 2026-12-07 with `tests/isolated.sh tests/test_realsites.py` (Chromium test build, Playwright Chromium,
headless). Only free or public test content; one page load and one short download for each site (lowest quality,
at most 60 MB, live streams 20 s). No login, no DRM. Run it again with `--site NAME` for one site.

For each site the script plays the video, waits up to 15 s for the item, checks the quality, audio and subtitle
choices, downloads the lowest quality (with the first supported subtitle) and checks the file with ffprobe and a
full decode. The root cause comes from the extension trace log (`__streamdl.logs()`).

## Results

| Site | URL | Player | Result | Root cause (trace log) | Gap to Video DownloadHelper |
|---|---|---|---|---|---|
| Wikimedia Commons | commons.wikimedia.org/wiki/File:Cat_behaviour_-_self-grooming.webm | TimedMediaHandler (video.js), WebM transcodes | OK: 480p VP9 transcode the player chose, 7.9 MB, 79 s | before the fix: wiki links like `File_talk:X.webm` were listed as videos and saved as HTML (fixed) | other transcodes (240p..1080p) are not offered as qualities of one item; the original file is a separate item |
| archive.org | archive.org/details/DuckandC1951 (Prelinger, public domain) | archive.org player (jwplayer) | OK: 240p H.264 + AAC, 37 MB, 555 s | 8 items: every derivative link plus the played file from the redirect host (`dnNNN.us.archive.org`) | one file listed twice (link and redirected request); derivatives not grouped as qualities |
| media.ccc.de | media.ccc.de/v/fsck-2026-160-... | native `<video>` with 4 `<source>` | OK: 576p H.264 + AAC, 29 MB, 938 s | 7 items: each `<source>`, mp3/opus links, mirror redirect of the played file | as archive.org: sources not grouped, mirror duplicate; no HLS (only for live events) |
| PeerTube | peertube.tv/w/a9656f39-... (public domain) | video.js + p2p-media-loader, HLS fMP4, separate audio | OK: 360p + AAC + English subtitles (tx3g), 6.9 MB, 102.5 s | P2P loader does not hide the master playlist | none found |
| Vimeo | player.vimeo.com/video/1084537 (CC BY) | Vimeo player | not tested | the page is a Cloudflare bot check in headless Chromium; we do not bypass it | JSON-DASH loader still untested on a real page |
| hls.js + Apple bipbop | hlsjs.video-dev.org/demo/?src=...img_bipbop_adv_example_fmp4/master.m3u8 | hls.js | OK: 270p + AAC + English subtitles, 37.9 MB, 600 s | before the fix: 24 video choices (each playlist once per audio group) and AC-3 preselected (fixed) | CEA-608 closed captions (`CLOSED-CAPTIONS`) not offered |
| video.js + Mux | videojs-http-streaming.netlify.app/?url=...x36xhzz.m3u8 | video.js (VHS) | FAIL: nothing listed | the page rewrites its query with replaceState 3 s after the playlist request; the URL change counts as a new page and removes the item (`REMOVE (tab navigated)`); a grace of 2 s (fixed) covers only the first rewrite | VDH keeps the item |
| dash.js + Akamai | reference.dashif.org/dash.js/...?mpd=...bbb_30fps.mpd | dash.js | OK: 180p H.264 + AAC, 20 MB, 634.6 s | none | none found |
| dash.js + livesim2 | ...?mpd=livesim2.dashif.org/livesim2/testpic_2s/Manifest.mpd | dash.js | OK (live): stopped after 20 s, 48 s of media | the recording starts at the start of the time-shift window (30 s), not at the live edge | VDH records from the live edge |
| Shaka + Angel One | shaka-player-demo.appspot.com/demo/#asset=...angel-one/dash.mpd | Shaka Player | partial: 144p + AAC, 1.7 MB, 60 s | 4 subtitles are WebVTT in MP4 (`wvtt`): listed, not supported; 10 WebM representations (VP9, Opus) skipped: `sidx: not found in the index range` (WebM uses Cues); first audio (es) preselected | `wvtt` subtitles; WebM DASH; audio language from the page or browser |
| Plyr | plyr.io | Plyr UI on hls.js, Mux HLS | OK: 360p + AAC + English subtitles, 30.4 MB, 183 s | three audio groups with the same name and codec are named by group id (`[audio-hi-0]`) | audio names could show the bitrate |
| hls.js + live HLS | hlsjs.video-dev.org/demo/?src=...demo.unified-streaming.com/k8s/live/scte35.isml/.m3u8 | hls.js | OK (live): stopped after 20 s, 416 s of media, 30 MB | the recording starts at the start of the 10 min DVR window | as livesim2: start at the live edge |

Akamai's live test stream (`moctobpltc-i.akamaihd.net/.../eight/playlist.m3u8`) answered 404 for its variants on
the test day; it was replaced by the Unified Streaming live demo. Its backup variants (`571329-b`) are now dropped
as redundant streams (fix below). Bitmovin's Sintel HLS answered 403 to plain requests and is not in the list.

All pages showed the item in 5 to 10 s after play. The Chromium build of Playwright plays H.264 in MSE
(`isTypeSupported("avc1")` true), so the players ran normally.

## Fixed after this run (with a case in tests/test_streamdl.py)

- Page links whose URL ends in a media extension but give HTML (Commons `File:X.webm` pages) are not listed
  (`det links`). A failed size check of a hidden item is a TRACE line, not an ERROR.
- Stop on a single file before it is complete saved an empty file and showed STOPPED. Now nothing is saved and the
  item says "Stopped: nothing saved" (`stop file`).
- A URL change by pushState/replaceState keeps items found in the last 2 s (`det replace`).
- HLS master: one quality for each video playlist (Apple lists each playlist once per audio group), redundant backup
  variants dropped, renditions with the same name named by codec ("English (AAC)", "English (AC-3)",
  "English (E-AC-3)"; before, the third kept the plain name), AAC preferred as default (`master3`).

## Open gaps (ranked)

1. Query rewrites after play (video.js demo) remove the item: a URL change is taken as a new page. Needs a better
   signal for a new page (for example: the media element of the page is still the same).
2. Live recordings start at the start of the DVR window (up to hours of media) instead of the live edge.
3. DASH `wvtt` subtitles (Shaka demo, many DASH packagers).
4. WebM DASH (Cues index) representations are skipped.
5. Default audio language: the first track, not the page or browser language (Angel One: Spanish).
6. Duplicate items for one file (link + redirected request: archive.org, media.ccc.de mirrors) and derivatives of
   one video not grouped as qualities.
7. HLS CEA-608/708 closed captions not offered.
8. Vimeo not testable headless (bot check); the JSON-DASH loader has no real-site check.

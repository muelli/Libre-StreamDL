# Segmentum on real sites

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

## Second run: site rules, groups, live edge (2026-12-07)

`tests/isolated.sh tests/test_realsites.py --site commons,archive,archive-list,mediaccc,videojs-mux,dashjs-livesim,shaka-angel`,
branch `features-sites`. The script now also checks: no file listed twice, at most N video items (derivatives
grouped), the preselected audio language, the item stays 8 s after play (URL rewrite), live media length.

| Site | Result | Items and choices |
|---|---|---|
| Wikimedia Commons | OK: 480p VP9, 7.9 MB, 79 s | 1 item: original + 480p VP9 + 240p VP9 + 360p MP4 transcodes as qualities (rule `commons`) |
| archive.org details page | OK: 240p H.264 + AAC (`_512kb.mp4`), 37 MB, 555 s | 4 items (were 8): one video with 4 qualities (`_512kb.mp4`, `.ia.mp4`, `.mp4`, `.ogv`), the separate edit, the MP3, the SRT subtitle; the redirect host file is no duplicate |
| archive.org download page | OK (list only) | the same video group with 4 qualities from the file list (rule `archive.org`, more than 30 links) |
| media.ccc.de | OK: 576p H.264 + AAC (`h264-sd`), 29 MB, 938 s | 3 items (were 7): one video with `h264-hd`, `webm-hd`, `h264-sd`, `webm-sd`, one MP3, the subtitle; no mirror duplicate |
| video.js + Mux | OK: 184p H.264 + AAC, 18.9 MB, 634.6 s | the item stays after the query rewrite (was: nothing listed) |
| dash.js + livesim2 | OK (live): stopped after 20 s, 24 s of media (was 48 s) | starts at the live edge |
| Shaka + Angel One | partial: 144p + AAC, 1.7 MB, 60 s; English audio preselected (was Spanish) | `wvtt` subtitles still not supported |

## Fixed after the first run (with a case in tests/test_streamdl.py)

- Page links whose URL ends in a media extension but give HTML (Commons `File:X.webm` pages) are not listed
  (`det links`). A failed size check of a hidden item is a TRACE line, not an ERROR.
- Stop on a single file before it is complete saved an empty file and showed STOPPED. Now nothing is saved and the
  item says "Stopped: nothing saved" (`stop file`).
- A URL change by pushState/replaceState keeps items found in the last 2 s (`det replace`).
- HLS master: one quality for each video playlist (Apple lists each playlist once per audio group), redundant backup
  variants dropped, renditions with the same name named by codec ("English (AAC)", "English (AC-3)",
  "English (E-AC-3)"; before, the third kept the plain name), AAC preferred as default (`master3`).
- Gap 1: a URL change keeps the items while a media element of the old URL plays the same source; the sources of
  removed media elements go (`--only-sites`: replace2, spa2).
- Gap 2: live HLS and DASH start at the live edge (3 segments); option for the whole time-shift window
  (`--only-sites`: dvre, dvrs).
- Gap 5: default audio in the page language, then the browser language (`--only-sites`: audio language).
- Gap 6: one file once (link and redirect), `<source>` lists and site rule groups as qualities (`--only-sites`).

## Open gaps (ranked)

Gaps 1, 2, 5 and 6 of the first run are fixed (see above). Open:

1. DASH `wvtt` subtitles: implemented (2026-12-09), tested with fixtures only; check the Shaka demo again.
2. WebM DASH (Cues index): implemented (2026-12-09), tested with fixtures only; check the Shaka demo again.
3. HLS CEA-608/708 closed captions: listed as "[not supported]"; not extracted (see ROADMAP).
4. Vimeo not testable headless (bot check); the JSON-DASH loader has no real-site check.
5. List pages that link to video pages (media.ccc.de conference pages, archive.org collections) offer nothing for
   "download all": following those links is crawling.

## Third run: more public sites (2026-12-09)

`tests/isolated.sh tests/test_realsites.py --site peertube-clipplace,peertube-framatube,peertube-blender,archive-audio,commons-audio,ard-mediathek,tagesschau,zdf`.
The script now also saves MKV, audio only and two separate files (`variants`) and can decline a cookie banner (`decline`).

| Site | Result | Notes |
|---|---|---|
| clip.place (PeerTube, "What is PeerTube?") | OK: 480p H.264 + AAC, 5.9 MB, 114 s, English subtitle (tx3g in MP4, subrip in MKV); audio only AAC 1.8 MB | HLS master with a subtitle rendition and muxed audio (no separate audio group, so "separate files" is not offered) |
| framatube.org (PeerTube 6) | OK: 240p H.264 + AAC, 3.6 MB, 114 s | the master has no subtitle renditions; the 34 captions are WebVTT files from the API (`/lazy-static/video-captions/`) and are not offered (open gap 7) |
| video.blender.org (PeerTube, 8 s) | OK: 720p H.264 + AAC, web video file (`object-storage/web_videos`), 1 MB | plain MP4, not HLS |
| archive.org audio (LibriVox) | OK: MP3 64 kb, 68 s | before the fix: 20 items (MP3 and Ogg of each chapter); now 10, each with MP3 and Ogg as qualities (rule `archive.org`) |
| Wikimedia Commons audio | OK: Ogg Vorbis, 1.8 MB, 265 s | native `<audio>` |
| ARD Mediathek (tagesschau in 100 Sekunden) | OK: 270p H.264 + AAC, 8 MB, 119 s; MKV, audio only and two files OK | before the fix: a second item for the I-frame playlist `iframes-f1-v1-a1.m3u8` (fixed: playlists of `EXT-X-I-FRAME-STREAM-INF` belong to the master) |
| tagesschau.de | OK: 270p H.264 + AAC, 49 MB (stopped at the cap) | same I-frame item (fixed) |
| ZDF Mediathek | OK: one progressive WebM (VP9 1080p + Opus, 52.6 MB, 101 s), saved byte for byte | no HLS: the player uses a plain file; ffmpeg reports bad Opus packets in the source itself; consent banner declined, the play control needs a click by position |
| DW | not tested | the video page URLs from the site listing answered 404 |
| podcast page (Logbuch Netzpolitik) | not tested | the page has no player that starts without a site specific click |

7. HLS: subtitles that a site gives only as WebVTT files outside the playlist: fixed for PeerTube (2026-12-09), which
   lists them in `/api/v1/videos/<id>/captions` (site rule field `captions`). Other sites with such files are not covered.

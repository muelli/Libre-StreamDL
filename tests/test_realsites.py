#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright==1.65.3"]
# ///
# Copyright (C) 2026 Tobias Mueller
#
# This file is part of StreamDL.
#
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# StreamDL is free software: you can redistribute it and/or modify
# it under the terms of the GNU Affero General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# StreamDL is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU Affero General Public License for more details.
#
# You should have received a copy of the GNU Affero General Public License
# along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
"""Segmentum on real public sites (Chromium test build, .output/chrome-mv3). Needs the network: not run in CI.

Only free or public test content. One page load and one short download for each site: no login, no DRM.
For each site: play, wait for the item (15 s), check the choices, download the lowest quality
(stop at --cap-mb or --max-seconds; live: after --live-seconds), check the file with ffprobe.
It prints one row for each site and the warnings of the trace log (the root cause of a failure).

Usage: ./build-chrome.sh && tests/isolated.sh tests/test_realsites.py [--site NAME[,NAME]] [--json FILE] [--headed]
Exit status 0 when each selected site gave a correct file; 1 otherwise.
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("--ext", default=os.path.join(HERE, "..", ".output", "chrome-mv3"))
ap.add_argument("--site", default="", help="comma-separated site names (default: all); --list shows them")
ap.add_argument("--list", action="store_true", help="print the site names and exit")
ap.add_argument("--headed", action="store_true")
ap.add_argument("--cap-mb", type=float, default=60, help="stop a download after this many MB (the part is saved)")
ap.add_argument("--max-seconds", type=float, default=150, help="stop a VOD download after this time")
ap.add_argument("--live-seconds", type=float, default=20, help="record live streams this long")
ap.add_argument("--json", help="also write the results (JSON) to this file")
ap.add_argument("--keep", action="store_true", help="keep the profile and the downloads")
args = ap.parse_args()

APPLE = "https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8"
MUX = "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8"
AKAMAI_DASH = "https://dash.akamaized.net/akamai/bbb_30fps/bbb_30fps.mpd"
LIVESIM = "https://livesim2.dashif.org/livesim2/testpic_2s/Manifest.mpd"
USP_LIVE = "https://demo.unified-streaming.com/k8s/live/scte35.isml/.m3u8"
ANGEL = "https://storage.googleapis.com/shaka-demo-assets/angel-one/dash.mpd"

# want: regex for the URL of the item to download. expect: what a correct result has.
#   type: item type; video/audio/subs: minimum number of choices; live; vcodec/acodec: ffprobe codec names;
#   audio_lang: the preselected audio track has this language; max_items: at most this many video items (grouped derivatives).
# pick: regex for the quality to download (default: the lowest). stay: the item must still be listed after this many
# seconds (a page that rewrites its URL). download: False only checks the list.
SITES = [
    dict(name="commons", player="MediaWiki TimedMediaHandler (video.js), WebM transcodes",
         url="https://commons.wikimedia.org/wiki/File:Cat_behaviour_-_self-grooming.webm",
         click=[".mw-tmh-play", "a.mw-tmh-play", ".vjs-big-play-button"], want=r"upload\.wikimedia\.org/.*\.webm", pick=r"vp9\.webm",
         expect=dict(type="VIDEO_FILE", acodec=None, video=3, max_items=1)),
    dict(name="archive", player="archive.org (jwplayer), MP4", url="https://archive.org/details/DuckandC1951",
         click=[".jw-display-icon-container", "button[aria-label='Play']"], want=r"DuckandC1951[._][^/]*\.(?:mp4|ogv)$", pick=r"_512kb\.mp4",
         expect=dict(type="VIDEO_FILE", vcodec="h264", acodec="aac", max_items=2)),
    dict(name="archive-list", player="archive.org download page (file list, no player)", url="https://archive.org/download/DuckandC1951/",
         want=r"DuckandC1951[._][^/]*\.(?:mp4|ogv)$", download=False, expect=dict(type="VIDEO_FILE", video=4, max_items=2)),
    dict(name="mediaccc", player="media.ccc.de (native <video> + <source>), MP4/WebM",
         url="https://media.ccc.de/v/fsck-2026-160-makebackups-ein-backupprojekt-fur-alle-die-mal-backups-einrichten-sollten",
         click=[".vjs-big-play-button", "video"], want=r"/(h264|webm)-(hd|sd)/", pick=r"h264-sd|576p \(MP4\)",
         expect=dict(type="VIDEO_FILE", vcodec="h264", acodec="aac", video=4, max_items=1)),
    dict(name="peertube", player="PeerTube (video.js + p2p-media-loader), HLS fMP4, separate audio, subtitles",
         url="https://peertube.tv/w/a9656f39-0499-48bc-96ae-cdd83426d56c",
         click=[".vjs-big-play-button"], want=r"master\.m3u8",
         expect=dict(type="VIDEO_M3U8_REMOTE", video=2, audio=1, subs=1, vcodec="h264", acodec="aac")),
    dict(name="peertube-clipplace", player="PeerTube on clip.place (HLS fMP4, caption)", variants=[dict(name="mkv", fmt="mkv"), dict(name="audio", audio_only=True)], 
         url="https://clip.place/w/7N2w9PASj74rnAsg6jMcYa", click=[".vjs-big-play-button"], want=r"master\.m3u8",
         expect=dict(type="VIDEO_M3U8_REMOTE", video=2, subs=1, vcodec="h264", acodec="aac")),
    dict(name="peertube-framatube", player="PeerTube on framatube.org (HLS fMP4, many caption languages)",
         url="https://framatube.org/w/9c9de5e8-0a1e-484a-b099-e80766180a6d", click=[".vjs-big-play-button"], want=r"master\.m3u8",
         expect=dict(type="VIDEO_M3U8_REMOTE", video=2, vcodec="h264", acodec="aac")),
    dict(name="peertube-blender", player="PeerTube on video.blender.org (CC BY-SA, 11 s, no audio track?)",
         url="https://video.blender.org/w/2b0eadea-17ac-4c08-90ec-fc603d7effa4", click=[".vjs-big-play-button"],
         want=r"master\.m3u8|\.mp4", expect=dict(video=1, vcodec="h264", acodec=None)),
    dict(name="archive-audio", player="archive.org (LibriVox audiobook, MP3 files)", url="https://archive.org/details/great_panjandrum_0906_librivox",
         click=[".jw-display-icon-container", "button[aria-label='Play']"], want=r"great_panjandrum_0906_librivox/[^/]*\.mp3$",
         expect=dict(type="AUDIO_FILE", video=3, acodec="mp3")),
    dict(name="commons-audio", player="Wikimedia Commons audio file (native <audio>, Ogg Vorbis)",
         url="https://commons.wikimedia.org/wiki/File:En-Butterfly(Loona_song)-article.ogg",
         click=[".mw-tmh-play", "a.mw-tmh-play", ".vjs-big-play-button"], want=r"upload\.wikimedia\.org/.*\.(ogg|oga|mp3)",
         expect=dict(type="AUDIO_FILE", video=0, acodec="vorbis")),
    dict(name="ard-mediathek", player="ARD Mediathek (own player, HLS/MP4), tagesschau in 100 Sekunden", variants=[dict(name="mkv", fmt="mkv"), dict(name="audio", audio_only=True), dict(name="separate", separate=True)], 
         url="https://www.ardmediathek.de/video/tagesschau24/tagesschau-in-100-sekunden/tagesschau24/Y3JpZDovL3RhZ2Vzc2NoYXUuZGUvNTFhMmZjNjEtMGM2Yi00NzljLTlmMmQtMGVkMThkMGQ2ZDBk",
         click=["button[aria-label*='Play']", "button[aria-label*='abspielen']", "[class*=play]"], want=r"\.(m3u8|mp4|mpd)",
         expect=dict(video=1, vcodec="h264", acodec="aac")),
    dict(name="tagesschau", player="tagesschau.de (own player, MP4 and HLS)", url="https://www.tagesschau.de/tagesschau/video-1697718.html",
         click=["button[aria-label*='Play']", "button[aria-label*='abspielen']", "[class*=play]"], want=r"\.(m3u8|mp4|mpd)",
         expect=dict(video=1, vcodec="h264", acodec="aac")),
    dict(name="zdf", player="ZDF Mediathek (own player, HLS/MP4), heute news clip", decline=["button:has-text('Ablehnen')"], url="https://www.zdf.de/video/heute-nachrichten/aufruf-widerstand-afd-video-100.html",
         click=["xy:64,540"], want=r"akamaihd\.net/.*\.(webm|mp4)",
         source_decode_errors=True,   # The bytes equal the source file (same size); its Opus packets are bad.
         expect=dict(type="VIDEO_FILE", vcodec="vp9", acodec="opus")),
    dict(name="vimeo", player="Vimeo embed (own player), CC BY Big Buck Bunny",
         url="https://player.vimeo.com/video/1084537",
         click=["button.vp-big-play-button", "button[aria-label='Play']", ".play"], want=r"\.(json|m3u8|mpd)",
         expect=dict(video=2, vcodec="h264", acodec="aac")),
    dict(name="hlsjs-apple", player="hls.js demo, Apple bipbop advanced (fMP4, 2 audio groups, subtitles)",
         url="https://hlsjs.video-dev.org/demo/?src=" + quote(APPLE, safe=""), want=r"bipbop_adv_example_fmp4/master",
         expect=dict(type="VIDEO_M3U8_REMOTE", video=8, audio=2, subs=1, vcodec="h264", acodec="aac")),
    dict(name="videojs-mux", player="video.js http-streaming demo, Mux test stream (MPEG-TS)",
         url="https://videojs-http-streaming.netlify.app/?url=" + quote(MUX, safe=""), click=[".vjs-big-play-button"],
         want=r"x36xhzz\.m3u8", stay=8, expect=dict(type="VIDEO_M3U8_REMOTE", video=3, vcodec="h264", acodec="aac")),
    dict(name="dashjs-akamai", player="dash.js reference player, Akamai BBB (SegmentTemplate)",
         url="https://reference.dashif.org/dash.js/latest/samples/dash-if-reference-player/index.html?mpd=" + quote(AKAMAI_DASH, safe="")
             + "&autoLoad=true&autoplay=true",
         click=["#load-button", ".load-button"], want=r"bbb_30fps\.mpd",
         expect=dict(type="VIDEO_DASH_XML", video=4, audio=1, vcodec="h264", acodec="aac")),
    dict(name="dashjs-livesim", player="dash.js reference player, DASH-IF livesim2 (dynamic MPD)",
         url="https://reference.dashif.org/dash.js/latest/samples/dash-if-reference-player/index.html?mpd=" + quote(LIVESIM, safe="")
             + "&autoLoad=true&autoplay=true",
         click=["#load-button", ".load-button"], want=r"Manifest\.mpd",
         expect=dict(type="VIDEO_DASH_XML", live=True, audio=1, vcodec="h264", acodec="aac")),
    dict(name="shaka-angel", player="Shaka Player demo, Angel One (DASH, 7 audio languages, text tracks)",
         url="https://shaka-player-demo.appspot.com/demo/#audiolang=en-US;textlang=en-US;uilang=en-US;asset=" + ANGEL
             + ";panel=CUSTOM%20CONTENT;build=compiled",
         click=[".shaka-play-button", "button[aria-label='Play']"], want=r"angel-one/dash\.mpd",
         expect=dict(type="VIDEO_DASH_XML", video=3, audio=2, subs=1, vcodec="h264", acodec="aac", audio_lang="en")),
    dict(name="plyr", player="Plyr demo (Plyr UI on hls.js, Mux HLS, audio groups, WebVTT captions)", url="https://plyr.io/",
         click=[".plyr__control--overlaid"], want=r"\.m3u8",
         expect=dict(type="VIDEO_M3U8_REMOTE", video=3, audio=1, subs=1, vcodec="h264", acodec="aac")),
    dict(name="hlsjs-live", player="hls.js demo, Unified Streaming live demo (MPEG-TS, SCTE-35, audio rendition)",
         url="https://hlsjs.video-dev.org/demo/?src=" + quote(USP_LIVE, safe=""), want=r"scte35\.isml/\.m3u8",
         expect=dict(type="VIDEO_M3U8_REMOTE", live=True, audio=1, vcodec="h264", acodec="aac")),
]
if args.list:
    print("\n".join(f"{s['name']:15} {s['url']}" for s in SITES))
    sys.exit(0)
picked = [s for s in SITES if not args.site or s["name"] in args.site.split(",")]
if not picked:
    sys.exit("no such site: " + args.site)

STREAM_TYPES = ("VIDEO_M3U8_REMOTE", "VIDEO_DASH_XML", "VIDEO_DASH_JSON", "VIDEO_M3U8_INLINE")
STATES = {0: "FETCHING", 1: "IDLE", 2: "INITIALIZING", 3: "STARTED", 4: "PAUSED", 5: "FAILED", 6: "COMPLETED", 7: "STOPPED", 8: "QUEUED"}


def probe(path: str) -> dict:
    r = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", path],
                       capture_output=True, text=True)
    return json.loads(r.stdout or "{}") if r.returncode == 0 else {}


def height_of(name: str) -> int:
    """Quality names have "720p" or "1280x720". A name without a height sorts last."""
    m = re.search(r"(\d{3,4})p\b", name) or re.search(r"\d+x(\d+)", name)
    return int(m.group(1)) if m else 10**6


def basename(url: str) -> str:
    return re.sub(r"[?#].*$", "", url).rstrip("/").rsplit("/", 1)[-1].lower()


def lowest(names: list[str]) -> int:
    real = [(height_of(n), -i, i) for i, n in enumerate(names) if n != "None" and "[DRM]" not in n]
    return min(real)[2] if real else 0


profile = tempfile.mkdtemp(prefix="streamdl-real-profile-")
dl_dir = tempfile.mkdtemp(prefix="streamdl-real-downloads-")
rows: list[dict] = []

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        profile, channel="chromium", headless=not args.headed,
        args=[f"--disable-extensions-except={args.ext}", f"--load-extension={args.ext}", "--autoplay-policy=no-user-gesture-required"],
        ignore_default_args=["--disable-extensions"], downloads_path=dl_dir, accept_downloads=True,
        viewport={"width": 1280, "height": 800})
    sw = next((w for w in ctx.service_workers if w.url.startswith("chrome-extension://")), None) \
        or ctx.wait_for_event("serviceworker", timeout=15_000)
    if sw.evaluate("() => globalThis.__streamdl && globalThis.__streamdl.api") != 2:
        sys.exit("no control API: build the test build with ./build-chrome.sh")

    def api(fn: str, *a):
        return sw.evaluate(f"(a) => globalThis.__streamdl.{fn}(...a)", list(a))

    for site in picked:
        name, exp = site["name"], site["expect"]
        row = dict(site=name, url=site["url"], player=site["player"], detected="n", seconds=None, items=[], choices="",
                   result="", file="", problems=[], trace=[])
        rows.append(row)
        print(f"\n=== {name}: {site['url']}", flush=True)
        api("clearLogs")
        st = ""
        pg = ctx.new_page()
        try:
            pg.goto(site["url"], wait_until="domcontentloaded", timeout=45_000)
        except Exception as e:
            row["problems"].append("page did not load: " + str(e)[:120])
            pg.close()
            continue
        t_play = time.time()
        time.sleep(3)
        # A cookie banner: decline the optional cookies (the choice that shares least) before play.
        for sel in site.get("decline", []):
            try:
                loc = pg.locator(sel).first
                if loc.is_visible(timeout=1500):
                    loc.click(timeout=3000)
                    print("  declined with", sel)
                    time.sleep(1.5)
                    break
            except Exception:
                pass
        for sel in site.get("click", []):
            if sel.startswith("xy:"):   # A play control that no selector finds: click at x,y.
                pg.mouse.click(*map(int, sel[3:].split(",")))
                print("  clicked at", sel[3:])
                break
            try:
                loc = pg.locator(sel).first
                if loc.is_visible(timeout=1500):
                    loc.click(timeout=3000)
                    print("  clicked", sel)
                    break
            except Exception:
                pass
        # Muted play in every frame: players without a visible button still start.
        for fr in pg.frames:
            try:
                fr.evaluate("() => document.querySelectorAll('video,audio').forEach(v => { v.muted = true; v.play().catch(() => {}); })")
            except Exception:
                pass
        # Pages change their URL (redirects, replaceState). Search the current URL, then the host.
        tab = -1
        for part in (pg.url[:60], site["url"][:60], re.sub(r"^https?://([^/]+).*", r"\1", pg.url)):
            tab = api("tabIdOf", part)
            if tab >= 0:
                break
        if tab < 0:
            row["problems"].append("tab not found")
            pg.close()
            continue
        mine = lambda: [i for i in api("list") if i["tabId"] == tab]
        hit = None
        while time.time() - t_play < 15 + 3:
            items = mine()
            hit = next((i for i in items if re.search(site["want"], i["url"])), None)
            if hit and hit["state"] != 0:
                break
            time.sleep(0.5)
        time.sleep(2)   # Late items (other qualities, subtitles).
        if site.get("stay") and hit:
            time.sleep(site["stay"])
            if not any(i["id"] == hit["id"] for i in mine()):
                row["problems"].append(f"the item was removed within {site['stay']} s (URL change taken as a new page)")
        items = mine()
        hit = next((i for i in items if re.search(site["want"], i["url"]) and i["state"] != 0), None) \
            or next((i for i in items if i["type"] in STREAM_TYPES), None) or (items[0] if items else None)
        row["items"] = [f"{i['type']} {i['url'][:220]} ({i['via']})" for i in items]
        row["badge"] = api("badge", tab)
        codec = pg.evaluate("() => window.MediaSource ? MediaSource.isTypeSupported('video/mp4; codecs=\"avc1.42E01E\"') : null")
        print(f"  tab {tab}: {len(items)} item(s), badge {row['badge']!r}; MSE H.264 support: {codec}")
        for s in row["items"]:
            print("   -", s)
        if not hit and any("challenge" in f.url for f in pg.frames):
            row["problems"].append("bot check page (not bypassed), site not tested")
        elif not hit:
            row["problems"].append("nothing listed within 15 s")
        else:
            row["detected"] = "y" if re.search(site["want"], hit["url"]) else "other"
            row["seconds"] = round(time.time() - t_play, 1)
            q = hit["qualities"]
            row["choices"] = f"{len(q['video'])} video, {len([a for a in q['audio'] if a != 'None'])} audio, {len(q.get('subtitles') or [])} subs"
            print(f"  item #{hit['id']} {hit['type']} state {STATES.get(hit['state'])} live={hit['live']} drm={hit['drm']} size={hit['size']} dur={hit['duration']}")
            print(f"  choices: video {q['video']}\n           audio {q['audio']}\n           subs  {q.get('subtitles')}  selected {hit['selected']}")
            if exp.get("type") and hit["type"] != exp["type"]:
                row["problems"].append(f"type {hit['type']}, expected {exp['type']}")
            nv, na, ns = len(q["video"]), len([a for a in q["audio"] if a != "None"]), len(q.get("subtitles") or [])
            if nv < exp.get("video", 1):
                row["problems"].append(f"{nv} video choice(s), expected >= {exp['video']}")
            if na < exp.get("audio", 0):
                row["problems"].append(f"{na} audio choice(s), expected >= {exp['audio']}")
            if ns < exp.get("subs", 0):
                row["problems"].append(f"{ns} subtitle choice(s), expected >= {exp['subs']}")
            if bool(hit["live"]) != bool(exp.get("live")):
                row["problems"].append(f"live={hit['live']}, expected {bool(exp.get('live'))}")
            if ns and all("not supported" in n for n in q["subtitles"]):
                row["problems"].append("no supported subtitle: " + ", ".join(q["subtitles"]))
            if len(set(q["video"])) < len(q["video"]):
                row["problems"].append("duplicate video choice names")
            names = [basename(i["url"]) for i in items if i["type"] in ("VIDEO_FILE", "AUDIO_FILE")]
            if len(set(names)) < len(names):
                row["problems"].append("one file listed twice: " + ", ".join(sorted({n for n in names if names.count(n) > 1})))
            videos = [i for i in items if i["type"].startswith("VIDEO")]
            if exp.get("max_items") and len(videos) > exp["max_items"]:
                row["problems"].append(f"{len(videos)} video items, expected <= {exp['max_items']} (derivatives not grouped)")
            if exp.get("audio_lang"):
                chosen_audio = q["audio"][hit["selected"]["audio"]] if q["audio"] else ""
                if not re.search(r"(^|[^a-z])" + exp["audio_lang"] + r"([^a-z]|$)", chosen_audio.lower()):
                    row["problems"].append(f"preselected audio {chosen_audio!r}, expected language {exp['audio_lang']}")

            # Lowest quality (or the `pick` one), the default audio, the first subtitle (tests the embedding).
            if site.get("download") is False:
                row["file"] = "(list only)"
                row["result"] = "listed"
            elif hit["state"] == 1:
                v = next((i for i, n in enumerate(q["video"]) if site.get("pick") and re.search(site["pick"], n)), None)
                v = lowest(q["video"]) if v is None else v
                sub = next((i for i, n in enumerate(q.get("subtitles") or []) if "not supported" not in n), -1)
                api("select", hit["id"], v, hit["selected"]["audio"], sub)
                chosen = api("get", hit["id"])
                print(f"  download: video {q['video'][v] if q['video'] else '-'} / audio {q['audio'][chosen['selected']['audio']] if q['audio'] else '-'}"
                      f" / subs {q['subtitles'][sub] if sub >= 0 else '-'}")
                api("start", hit["id"])
                t0, stopped, last = time.time(), "", None
                limit = args.live_seconds if hit["live"] else args.max_seconds
                while True:
                    time.sleep(1)
                    last = api("get", hit["id"])
                    st = STATES.get(last["state"])
                    if st in ("COMPLETED", "FAILED", "STOPPED", "IDLE"):
                        break
                    done = (last["progress"] or {}).get("doneBytes", 0)
                    if not stopped and (done > args.cap_mb * 2**20 or time.time() - t0 > limit):
                        stopped = f"stopped after {time.time() - t0:.0f} s, {done / 2**20:.1f} MB"
                        print("  " + stopped, flush=True)
                        api("stop", hit["id"])
                    if time.time() - t0 > limit + 180:
                        row["problems"].append("download did not end")
                        api("cancel", hit["id"])
                        break
                st = STATES.get(last["state"])
                row["result"] = st + (" (" + stopped + ")" if stopped else "")
                print(f"  ended {st} in {time.time() - t0:.0f} s" + (f": {last['error']}" if last.get("error") else ""))
                if st == "FAILED":
                    row["problems"].append("download failed: " + (last.get("error") or "")[:160])
                dl = next((d for d in api("downloads") if d["id"] == last.get("downloadId")), None)
                if dl and dl["state"] == "complete":
                    f = dl["filename"]
                    info = probe(f)
                    vs = [s for s in info.get("streams", []) if s["codec_type"] == "video"]
                    au = [s for s in info.get("streams", []) if s["codec_type"] == "audio"]
                    su = [s for s in info.get("streams", []) if s["codec_type"] == "subtitle"]
                    dur = float(info.get("format", {}).get("duration", 0) or 0)
                    row["file"] = (f"{os.path.getsize(f) / 2**20:.1f} MB, {dur:.1f} s, "
                                   + ", ".join(f"{s['codec_name']} {s.get('height', '')}".strip() for s in vs + au)
                                   + (", subs " + ",".join(s["codec_name"] + ":" + s.get("tags", {}).get("language", "?") for s in su) if su else ""))
                    print("  file:", os.path.basename(last.get("fileName") or f), row["file"])
                    if not info:
                        row["problems"].append("ffprobe cannot read the file")
                    if exp.get("vcodec") and not any(s["codec_name"] == exp["vcodec"] for s in vs):
                        row["problems"].append(f"no {exp['vcodec']} video in the file")
                    if not vs and exp.get("type") != "AUDIO_FILE":
                        row["problems"].append("no video stream")
                    if exp.get("acodec") and not any(s["codec_name"] == exp["acodec"] for s in au):
                        row["problems"].append(f"no {exp['acodec']} audio in the file")
                    if exp.get("acodec") is None and "acodec" not in exp and not au:
                        row["problems"].append("no audio stream")
                    if q["video"] and vs and height_of(q["video"][v]) < 10**6 and abs(vs[0].get("height", 0) - height_of(q["video"][v])) > 16:
                        row["problems"].append(f"file is {vs[0].get('height')}p, chosen {q['video'][v]}")
                    if sub >= 0 and not su:
                        row["problems"].append("chosen subtitle not in the file")
                    full = hit.get("duration") or last.get("duration")
                    if not stopped and full and abs(dur - full) > max(2.0, 0.02 * full):
                        row["problems"].append(f"duration {dur:.1f} s, playlist says {full:.1f} s")
                    # Live: the recording starts at the live edge (3 segments back), not at the start of the window.
                    if hit["live"] and dur > args.live_seconds + 40:
                        row["problems"].append(f"live: {dur:.0f} s of media for {args.live_seconds:.0f} s of recording (not from the live edge)")
                    r = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-f", "null", "-"], capture_output=True, text=True)
                    if r.stderr.strip() and not site.get("source_decode_errors"):
                        row["problems"].append("decode errors: " + r.stderr.strip().splitlines()[0][:120])
                    if not args.keep:
                        os.remove(f)
                elif st in ("COMPLETED", "STOPPED"):
                    row["problems"].append("no finished browser download")
            else:
                row["problems"].append(f"item not ready (state {STATES.get(hit['state'])}): {hit.get('error') or ''}"[:200])
        # Other outputs of the same item (same choices): MKV, audio only, video and audio as two files.
        if hit and site.get("variants") and st == "COMPLETED" and not hit["live"]:
            for var in site["variants"]:
                api("output", hit["id"], var.get("fmt", "mp4"), bool(var.get("audio_only")), bool(var.get("separate")))
                before = {d["id"] for d in api("downloads")}
                api("start", hit["id"])
                t0 = time.time()
                while STATES.get(api("get", hit["id"])["state"]) not in ("COMPLETED", "FAILED", "STOPPED", "IDLE") and time.time() - t0 < 150:
                    time.sleep(1)
                last = api("get", hit["id"])
                vst = STATES.get(last["state"])
                new = []
                for _ in range(20):
                    new = [d for d in api("downloads") if d["id"] not in before and d["state"] == "complete"]
                    if new:
                        break
                    time.sleep(0.5)
                vname = var["name"]
                desc = []
                for d in new:
                    info = probe(d["filename"])
                    kinds = ",".join(s2["codec_type"][0] + ":" + s2["codec_name"] for s2 in info.get("streams", []))
                    desc.append(f"{os.path.splitext(d['filename'])[1]} {os.path.getsize(d['filename']) / 2**20:.1f} MB {float(info.get('format', {}).get('duration', 0) or 0):.1f} s [{kinds}]")
                    if not info:
                        row["problems"].append(f"{vname}: ffprobe cannot read the file")
                    if var.get("audio_only") and any(s2["codec_type"] == "video" for s2 in info.get("streams", [])):
                        row["problems"].append(f"{vname}: video stream in an audio only file")
                    if var.get("fmt") == "mkv" and "matroska" not in info.get("format", {}).get("format_name", ""):
                        row["problems"].append(f"{vname}: not Matroska")
                    if not args.keep:
                        os.remove(d["filename"])
                if vst != "COMPLETED" or len(new) != (2 if var.get("separate") else 1):
                    row["problems"].append(f"{vname}: {vst}, {len(new)} file(s) {last.get('error') or ''}"[:200])
                row.setdefault("variants", []).append(f"{vname}: {'; '.join(desc) or vst}")
                print(f"  variant {vname}: {vst}; {'; '.join(desc)}", flush=True)
        logs = api("logs", 5000)
        row["trace"] = [l for l in logs if re.search(r" - (ERROR|WARN) - |REMOVE|KEEP|SPA navigation", l)][-12:]
        for l in row["trace"]:
            print("  [trace]", l[:300])
        print("  problems:", row["problems"] or "none", flush=True)
        try:
            pg.goto("about:blank")
        except Exception:
            pass
        pg.close()
    ctx.close()

print("\n| site | detected | s | choices | result | file | problems |\n|---|---|---|---|---|---|---|")
for r in rows:
    print(f"| {r['site']} | {r['detected']} | {r['seconds'] or ''} | {r['choices']} | {r['result']} | {r['file']} | {'; '.join(r['problems']) or 'none'} |")
if args.json:
    with open(args.json, "w") as f:
        json.dump(rows, f, indent=1)
if not args.keep:
    shutil.rmtree(profile, ignore_errors=True)
    shutil.rmtree(dl_dir, ignore_errors=True)
else:
    print("kept:", profile, dl_dir)
bad = [r["site"] for r in rows if r["detected"] != "y" or not r["file"] or r["problems"]]
print("\n" + ("ALL SITES PASSED" if not bad else "SITES WITH PROBLEMS: " + ", ".join(bad)))
sys.exit(1 if bad else 0)

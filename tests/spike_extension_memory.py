#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["websockets>=13"]
# ///
"""Memory of the real extension during a big HLS download, measured WITHOUT Playwright/CDP on the offscreen document.

spike_fetch_memory.py showed that a Playwright-driven browser grows ~0.8 per fetched byte in the renderer even for a page
that fetches and discards (CDP network tracking), so the number in test_streamdl.py overstates the extension's own use.
Here a plain headless Chromium (throw-away profile, extension loaded) is only touched through the debugging socket of the
service worker target (start the download, poll its state); memory is read from /proc per process type.
Fixture: 40 x ~7 MB 720p transport-stream segments, generated with ffmpeg, served on 127.0.0.1.
"""
import argparse, json, os, re, shutil, socketserver, subprocess, sys, tempfile, threading, time, urllib.request
import http.server
from websockets.sync.client import connect

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("--ext", default=os.path.join(HERE, "..", ".output", "chrome-mv3"))
ap.add_argument("--segments", type=int, default=40)
ap.add_argument("--spike", default="", help="value of the temporary storage key `spike` read by the extension (needs the SPIKE-TEMP build)")
ap.add_argument("--fmt", default="ts", choices=["ts", "fmp4"], help="segment format of the fixture")
ap.add_argument("--keep-out", action="store_true", help="keep the output file")
args = ap.parse_args()
SEG_S = 10


def ff(*a):
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", *a], capture_output=True, text=True)
    if r.returncode:
        sys.exit("ffmpeg failed: " + r.stderr)


work = tempfile.mkdtemp(prefix="streamdl-extmem-")
fx = os.path.join(work, "fx"); os.makedirs(fx)
base = os.path.join(fx, "base.ts")
ff("-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25,noise=alls=40:allf=t", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100",
   "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "6M", "-maxrate", "6M", "-bufsize", "6M", "-g", "50", "-sc_threshold", "0",
   "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-t", str(SEG_S - 0.5), "-f", "mpegts", base)
if args.fmt == "ts":
    lines = ["#EXTM3U", "#EXT-X-VERSION:3", f"#EXT-X-TARGETDURATION:{SEG_S}", "#EXT-X-PLAYLIST-TYPE:VOD"]
    for i in range(args.segments):
        n = f"s{i:03d}.ts"
        ff("-i", base, "-c", "copy", "-output_ts_offset", str(i * SEG_S), "-f", "mpegts", os.path.join(fx, n))
        lines += [f"#EXTINF:{SEG_S}.000,", n]
    lines.append("#EXT-X-ENDLIST")
    open(os.path.join(fx, "index.m3u8"), "w").write("\n".join(lines) + "\n")
else:   # one fMP4 HLS (init segment + .m4s): the TS copies with timestamp offsets joined, then repackaged with stream copy
    allts = os.path.join(work, "all.ts")
    with open(allts, "wb") as out_f:
        for i in range(args.segments):
            piece = os.path.join(work, "piece.ts")
            ff("-i", base, "-c", "copy", "-output_ts_offset", str(i * SEG_S), "-f", "mpegts", piece)
            out_f.write(open(piece, "rb").read())
    ff("-i", allts, "-c", "copy", "-bsf:a", "aac_adtstoasc", "-f", "hls", "-hls_time", str(SEG_S), "-hls_playlist_type", "vod",
       "-hls_segment_type", "fmp4", "-hls_fmp4_init_filename", "init.mp4", "-hls_segment_filename", os.path.join(fx, "s%03d.m4s"),
       os.path.join(fx, "index.m3u8"))
    os.remove(allts)
os.remove(base)


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=fx, **k)

    def log_message(self, *a):
        pass

    def guess_type(self, path):
        return {".m3u8": "application/vnd.apple.mpegurl", ".ts": "video/mp2t", ".m4s": "video/iso.segment", ".mp4": "video/mp4"}.get(os.path.splitext(path)[1], "application/octet-stream")

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()


class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


srv = S(("127.0.0.1", 0), H)
threading.Thread(target=srv.serve_forever, daemon=True).start()
PORT = srv.server_address[1]


def chromium_pids(root):
    kids = {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                kids.setdefault(int(open(f"/proc/{d}/stat").read().rsplit(")", 1)[1].split()[1]), []).append(int(d))
            except OSError:
                pass
    out, todo = [root], [root]
    while todo:
        for c in kids.get(todo.pop(), []):
            out.append(c); todo.append(c)
    return out


def kind(pid):
    try:
        cmd = open(f"/proc/{pid}/cmdline", "rb").read()
    except OSError:
        return "?"
    m = re.search(rb"--type=([\w-]+)", cmd)
    t = m.group(1).decode() if m else "browser"
    if t == "utility":
        sm = re.search(rb"--utility-sub-type=([\w.]+)", cmd)
        t = "utility:" + (sm.group(1).decode().split(".")[-1] if sm else "")
    return t


TIMELINE = []   # (seconds, {pid: (kind, MB)})


def anon_pids(root):
    res = {}
    for p in chromium_pids(root):
        try:
            for line in open(f"/proc/{p}/smaps_rollup"):
                if line.startswith("Anonymous:"):
                    res[p] = (kind(p), int(line.split()[1]) / 1024)
                    break
        except OSError:
            pass
    return res


def anon(root):
    res = {}
    for p in chromium_pids(root):
        try:
            for line in open(f"/proc/{p}/smaps_rollup"):
                if line.startswith("Anonymous:"):
                    k = kind(p); res[k] = res.get(k, 0) + int(line.split()[1]) / 1024
                    break
        except OSError:
            pass
    return res


def chrome_path():
    out = subprocess.run(["bash", "-c", "ls -d $HOME/.cache/ms-playwright/chromium-*/chrome-linux64/chrome | tail -1"], capture_output=True, text=True).stdout.strip()
    if not out:
        sys.exit("no Playwright Chromium found")
    return out


prof = os.path.join(work, "profile"); dls = os.path.join(work, "downloads"); os.makedirs(os.path.join(prof, "Default")); os.makedirs(dls)
json.dump({"download": {"default_directory": dls, "prompt_for_download": False}, "savefile": {"default_directory": dls}},
          open(os.path.join(prof, "Default", "Preferences"), "w"))
DEBUG = 9333 + os.getpid() % 500
proc = subprocess.Popen([chrome_path(), "--headless=new", "--no-sandbox", f"--user-data-dir={prof}", f"--remote-debugging-port={DEBUG}",
                         "--no-first-run", "--disable-gpu", f"--disable-extensions-except={args.ext}", f"--load-extension={args.ext}",
                         "about:blank"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def _cdp(ws_url, expr, timeout):
    with connect(ws_url, max_size=None, open_timeout=10) as ws:
        ws.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {"expression": expr, "awaitPromise": True, "returnByValue": True}}))
        while True:
            m = json.loads(ws.recv(timeout=timeout))
            if m.get("id") == 1:
                if "exceptionDetails" in m.get("result", {}):
                    raise RuntimeError(m["result"]["exceptionDetails"])
                return m["result"]["result"].get("value")


def sw_eval(expr, timeout=30):
    """Evaluate in the StreamDL service worker through its own debugging socket only (nothing is attached to the
    offscreen document). Chromium itself runs other extensions' workers; the right one is the one with __streamdl."""
    for _ in range(60):
        try:
            tg = json.load(urllib.request.urlopen(f"http://127.0.0.1:{DEBUG}/json/list", timeout=3))
            for t in tg:
                if t["type"] == "service_worker" and t["url"].startswith("chrome-extension://"):
                    if _cdp(t["webSocketDebuggerUrl"], "typeof globalThis.__streamdl", 5) == "object":
                        return _cdp(t["webSocketDebuggerUrl"], expr, timeout)
        except RuntimeError:
            raise
        except Exception:
            pass
        time.sleep(0.5)
    raise RuntimeError("no StreamDL service worker target")


try:
    time.sleep(3)
    api = None
    for _ in range(30):
        api = sw_eval("globalThis.__streamdl && globalThis.__streamdl.api")
        if api:
            break
        time.sleep(1)
    print("control API:", api, sw_eval("JSON.stringify({href: self.location.href, keys: Object.getOwnPropertyNames(globalThis).filter(k => k.startsWith('__')), id: chrome.runtime.id})"))
    sw_eval(f"globalThis.__streamdl.detect('http://127.0.0.1:{PORT}/index.m3u8', 'application/vnd.apple.mpegurl')")
    items = []
    for _ in range(20):
        items = sw_eval("globalThis.__streamdl.list()") or []
        if items:
            break
        time.sleep(0.5)
    assert items, "nothing listed"
    iid = items[0]["id"]
    if args.spike:
        sw_eval(f"chrome.storage.local.set({{spike: {json.dumps(args.spike)}}}).then(() => 0)")
    time.sleep(4)   # let the browser settle
    base_mem = anon(proc.pid)
    peak = dict(base_mem)
    stop = threading.Event()

    def sample():
        while not stop.is_set():
            pp = anon_pids(proc.pid)
            TIMELINE.append((time.time() - t0, pp))
            tot = {}
            for _, (k, v) in pp.items():
                tot[k] = tot.get(k, 0) + v
            for k, v in tot.items():
                peak[k] = max(peak.get(k, 0), v)
            stop.wait(0.2)
    T_START = time.time()
    t0 = T_START
    th = threading.Thread(target=sample, daemon=True); th.start()
    sw_eval(f"globalThis.__streamdl.start({iid}); 0")
    out = None
    if args.spike in ("nomux", "readonly", "demux", "demux-blob"):
        sw_eval(f"globalThis.__streamdl.waitFor({iid}, 'COMPLETED', 120000).then(() => 0)", timeout=130)
        out = "-"
    while out is None and time.time() - t0 < 300:
        time.sleep(3)
        fs = [f for f in os.listdir(dls) if f.endswith(".mp4")]
        if fs:
            out = os.path.join(dls, fs[0])
            break
    dt = time.time() - t0
    time.sleep(1)
    stop.set(); th.join()
    if not out:
        sys.exit("no mp4 appeared in 300 s")
    try:
        logs = sw_eval("globalThis.__streamdl.logs(400)") or []
        open(os.environ.get("SPIKE_LOGS", "/dev/null"), "w").write("\n".join(str(x) for x in logs))
    except Exception as e:
        print("logs failed:", e)
    size = max(os.path.getsize(out) / 2**20, 1.0) if not args.spike else 280.0   # a discarded output is empty: use the normal size
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], capture_output=True, text=True) if out != "-" else type("R", (), {"stdout": "n/a"})()
    print(f"output {size:.0f} MB in {dt:.0f}s, duration {r.stdout.strip()} s")
    grow = {k: max(0.0, peak[k] - base_mem.get(k, 0)) for k in peak}
    print("peak growth MB by process type (no CDP on the offscreen document):",
          ", ".join(f"{k} +{v:.0f}" for k, v in sorted(grow.items(), key=lambda kv: -kv[1])))
    big = max((p for _, pp in TIMELINE for p, (k, _) in pp.items() if k == "renderer"), key=lambda p: max(pp[p][1] for _, pp in TIMELINE if p in pp))
    rend = sorted({p for _, pp in TIMELINE for p, (k, _) in pp.items() if k == "renderer"})
    print("renderer pids, first/peak MB:", ", ".join(f"{p}: {next(pp[p][1] for _, pp in TIMELINE if p in pp):.0f}/{max(pp[p][1] for _, pp in TIMELINE if p in pp):.0f}" for p in rend))
    print("timeline of the biggest renderer (s: MB):", " ".join(f"{t:.0f}:{pp[big][1]:.0f}" for i, (t, pp) in enumerate(TIMELINE) if i % 5 == 0 and big in pp))
    print(f"total +{sum(grow.values()):.0f} MB = {sum(grow.values()) / size:.0%} of the output; baseline {sum(base_mem.values()):.0f} MB")
finally:
    proc.terminate()
    try:
        proc.wait(10)
    except Exception:
        proc.kill()
    shutil.rmtree(work, ignore_errors=True)

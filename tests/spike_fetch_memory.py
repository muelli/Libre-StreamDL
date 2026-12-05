#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright==1.65.3"]
# ///
"""Fetch-only memory spike (ROADMAP step 1): where does Chromium memory go while many MB are fetched?

A plain page on http://localhost serves 40 synthetic "segments" (default 7.5 MB each, 300 MB) from this script.
A Worker fetches them with 4 in flight, per variant:
  discard : read every chunk, drop it                      (cost of fetching alone)
  opfs    : read every chunk, write it to OPFS with a sync access handle   (what SegmentWorker does)
  opfs-main : like opfs, but the stream is read in the page (no Worker), written via createWritable
Memory is the private anonymous memory per Chromium process type (browser, renderer, network utility, gpu ...),
sampled every 0.2 s from /proc; the report is the peak above the value before the run, per type, in MB.
Fresh browser (throw-away profile) per variant.  No extension, no profile of the user's.
"""
import argparse, os, re, shutil, tempfile, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--segments", type=int, default=40)
ap.add_argument("--seg-mb", type=float, default=7.5)
ap.add_argument("--parallel", type=int, default=4)
ap.add_argument("--variants", default="discard,opfs,opfs-main")
ap.add_argument("--headed", action="store_true")
ap.add_argument("--raw", action="store_true", help="plain chromium process, page reports to /done, no CDP/Playwright attached")
ap.add_argument("--no-store", action="store_true", help="answer with Cache-Control: no-store")
args = ap.parse_args()

SEG = int(args.seg_mb * 2**20)
BUF = os.urandom(1 << 20) * int(args.seg_mb + 1)   # incompressible-ish, reused for every segment


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_GET(self):
        if self.path.startswith("/start"):
            START.set(); self.send_response(200); self.send_header("Content-Length", "0"); self.end_headers()
            return
        if self.path.startswith("/done"):
            DONE.set(); self.send_response(200); self.send_header("Content-Length", "0"); self.end_headers()
            return
        if self.path.startswith("/run/"):
            v = self.path[5:]
            if v == "opfs-main":
                js = "(" + MAIN + ")([location.origin,%d,%d]).then(()=>fetch('/done'))" % (args.segments, args.parallel)
            else:
                mode = "opfs" if v == "opfs" else "discard"
                src = WORKER % (repr(f"http://localhost:{PORT}"), args.segments, args.parallel, repr(mode), SEG)
                js = "const w=new Worker(URL.createObjectURL(new Blob([%r],{type:'text/javascript'})));w.onmessage=()=>fetch('/done')" % src
            body = ("<!doctype html><title>spike</title><script>setTimeout(()=>{fetch('/start');" + js + "},5000)</script>").encode()
            self.send_response(200); self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            return
        if self.path == "/":
            body = b"<!doctype html><title>spike</title>"
            self.send_response(200); self.send_header("Content-Type", "text/html")
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            return
        self.send_response(200)
        self.send_header("Content-Type", "video/mp2t")
        self.send_header("Content-Length", str(SEG))
        if args.no_store:
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        mv = memoryview(BUF)
        try:
            for i in range(0, SEG, 65536):
                self.wfile.write(mv[i:min(i + 65536, SEG)])
        except OSError:
            pass


DONE = threading.Event(); START = threading.Event()
srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()


def chromium_pids(root: int) -> list[int]:
    kids: dict[int, list[int]] = {}
    for d in os.listdir("/proc"):
        if d.isdigit():
            try:
                with open(f"/proc/{d}/stat") as f:
                    kids.setdefault(int(f.read().rsplit(")", 1)[1].split()[1]), []).append(int(d))
            except OSError:
                pass
    out, todo = [], [root]
    while todo:
        p = todo.pop()
        out.append(p)
        todo += kids.get(p, [])
    return out


def kind(pid: int) -> str:
    """Process type from the command line (helpers rewrite argv into one string, so search it as a whole)."""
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


def anon_by_kind(root: int) -> dict[str, float]:
    res: dict[str, float] = {}
    for p in chromium_pids(root):
        try:
            for line in open(f"/proc/{p}/smaps_rollup"):
                if line.startswith("Anonymous:"):
                    k = kind(p)
                    res[k] = res.get(k, 0) + int(line.split()[1]) / 1024
                    break
        except OSError:
            pass
    return res


WORKER = r"""
const [base, n, par, mode, segSize] = [%s, %d, %d, %s, %d];
let next = 0, total = 0;
async function one(i) {
  const res = await fetch(base + '/seg' + i + '.ts');
  const rd = res.body.getReader();
  let access = null;
  if (mode === 'opfs') {
    const root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle('s' + i, {create: true});
    access = await fh.createSyncAccessHandle(); access.truncate(0);
  }
  let at = 0;
  for (;;) {
    const r = await rd.read();
    if (r.value) { if (access) { access.write(r.value, {at}); } at += r.value.length; total += r.value.length; }
    if (r.done) break;
  }
  if (access) { access.flush(); access.close(); }
}
async function lane() { while (next < n) { await one(next++); } }
Promise.all(Array.from({length: par}, lane)).then(() => postMessage({done: total}), e => postMessage({error: String(e)}));
"""

MAIN = r"""
async ([base, n, par]) => {
  let next = 0, total = 0;
  const root = await navigator.storage.getDirectory();
  async function one(i) {
    const res = await fetch(base + '/seg' + i + '.ts');
    const fh = await root.getFileHandle('m' + i, {create: true});
    const w = await fh.createWritable();
    await res.body.pipeTo(w);
    total += (await fh.getFile()).size;
  }
  async function lane() { while (next < n) { await one(next++); } }
  await Promise.all(Array.from({length: par}, lane));
  return total;
}
"""


def run_raw(variant: str) -> dict[str, float]:
    import subprocess
    with sync_playwright() as p:
        exe = p.chromium.executable_path
    prof = tempfile.mkdtemp(prefix="spike-profile-")
    DONE.clear(); START.clear()
    proc = subprocess.Popen([exe, "--headless=new", "--no-sandbox", f"--user-data-dir={prof}", "--no-first-run",
                             "--disable-gpu", f"http://localhost:{PORT}/run/{variant}"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        time.sleep(4)   # page loaded, waiting 5 s before it starts
        base = anon_by_kind(proc.pid)
        peak = dict(base)
        stop = threading.Event()

        def sample():
            while not stop.is_set():
                for k, v in anon_by_kind(proc.pid).items():
                    peak[k] = max(peak.get(k, 0), v)
                stop.wait(0.2)
        t = threading.Thread(target=sample, daemon=True); t.start()
        START.wait(10)
        t0 = time.time()
        ok = DONE.wait(120)
        dt = time.time() - t0
        time.sleep(0.5)
        stop.set(); t.join()
        res = {k: max(0.0, peak.get(k, 0) - base.get(k, 0)) for k in peak}
        res["_MB"] = args.segments * args.seg_mb if ok else 0
        res["_s"] = dt
        return res
    finally:
        proc.terminate()
        time.sleep(1)
        shutil.rmtree(prof, ignore_errors=True)


def run(variant: str) -> dict[str, float]:
    if args.raw:
        return run_raw(variant)
    prof = tempfile.mkdtemp(prefix="spike-profile-")
    try:
        with sync_playwright() as p:
            ctx = p.chromium.launch_persistent_context(prof, channel="chromium", headless=not args.headed)
            root = next(iter(chromium_pids_of(ctx)), None)
            page = ctx.new_page()
            page.goto(f"http://localhost:{PORT}/")
            time.sleep(1.5)
            base = anon_by_kind(root)
            peak = dict(base)
            stop = threading.Event()

            def sample():
                while not stop.is_set():
                    for k, v in anon_by_kind(root).items():
                        peak[k] = max(peak.get(k, 0), v)
                    stop.wait(0.2)
            t = threading.Thread(target=sample, daemon=True); t.start()
            t0 = time.time()
            origin = f"http://localhost:{PORT}"
            if variant == "opfs-main":
                total = page.evaluate(MAIN, [origin, args.segments, args.parallel])
            else:
                mode = "opfs" if variant == "opfs" else "discard"
                total = page.evaluate("""([src]) => new Promise((ok, bad) => {
                    const w = new Worker(URL.createObjectURL(new Blob([src], {type: 'text/javascript'})));
                    w.onmessage = e => e.data.error ? bad(e.data.error) : ok(e.data.done);
                })""", [WORKER % (repr(origin), args.segments, args.parallel, repr(mode), SEG)])
            dt = time.time() - t0
            time.sleep(0.5)
            stop.set(); t.join()
            ctx.close()
            res = {k: max(0.0, peak.get(k, 0) - base.get(k, 0)) for k in peak}
            res["_MB"] = total / 2**20
            res["_s"] = dt
            return res
    finally:
        shutil.rmtree(prof, ignore_errors=True)


def chromium_pids_of(ctx) -> list[int]:
    # the browser process is the parent of everything Playwright launched; find it by the profile arg
    me = os.getpid()
    for p in chromium_pids(me):
        try:
            cmd = open(f"/proc/{p}/cmdline", "rb").read()
        except OSError:
            continue
        if b"--user-data-dir=" in cmd and b"--type=" not in cmd:
            return [p]
    return []


print(f"{args.segments} x {args.seg_mb} MB, {args.parallel} in flight")
for v in args.variants.split(","):
    r = run(v)
    mb, s = r.pop("_MB"), r.pop("_s")
    parts = "  ".join(f"{k} +{x:.0f}" for k, x in sorted(r.items(), key=lambda kv: -kv[1]) if x >= 0)
    print(f"{v:10s} fetched {mb:.0f} MB in {s:.1f}s | peak anon growth MB: total +{sum(r.values()):.0f}  [{parts}]", flush=True)

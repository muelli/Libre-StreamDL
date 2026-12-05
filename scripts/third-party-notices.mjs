// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Writes public/THIRD-PARTY-NOTICES.txt (shipped inside the extension) with the licence texts of every third-party
// package that ends up in the built extension. The list below was taken from the source maps of a production build
// (see LICENSES/THIRD-PARTY.md, "How the list was made"); re-check it when dependencies change.
// Usage: pnpm notices

import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

// [package, resolved from (a package directory relative to which it is looked up), what is bundled]
const BUNDLED = [
  ["mediabunny", ".", "media demuxing/muxing (remux to MP4); whole library code"],
  ["m3u8-parser", ".", "HLS playlist parser"],
  ["@videojs/vhs-utils", "m3u8-parser", "helpers used by m3u8-parser"],
  ["@babel/runtime", "m3u8-parser", "helpers used by m3u8-parser"],
  ["global", "m3u8-parser", "window.js, used by m3u8-parser"],
  ["eventemitter3", ".", "event emitter"],
  ["@fortawesome/fontawesome-free", ".", "css/all.css and the webfonts (icons in the popup)"],
  ["wxt", ".", "small runtime helpers (browser shim, background/content script wrappers)"],
  ["@wxt-dev/browser", "wxt", "browser/chrome API shim"],
  ["vite-plugin-node-polyfills", ".", "Buffer/global shims"],
  // inlined into vite-plugin-node-polyfills' shims/buffer/dist/index.js
  ["buffer", null, "inlined in the Buffer shim of vite-plugin-node-polyfills"],
  ["base64-js", null, "inlined in the Buffer shim of vite-plugin-node-polyfills"],
  ["ieee754", null, "inlined in the Buffer shim of vite-plugin-node-polyfills"],
];

function pkgDir(name, from) {
  if (from !== null) {
    // node resolution by directory (package "exports" may hide package.json): base/node_modules/name, or a sibling
    // in the pnpm virtual store (.pnpm/<pkg>@<v>/node_modules/<dep>)
    const base = from === "." ? root : pkgDir(from, ".");
    const nm = base.slice(0, base.lastIndexOf("node_modules") + "node_modules".length);
    for (const c of [path.join(base, "node_modules", name), path.join(nm, name)])
      if (fs.existsSync(path.join(c, "package.json"))) return fs.realpathSync(c);
    throw new Error(`cannot resolve ${name} from ${base}`);
  }
  // not resolvable from a package: take the copy in the pnpm store (same author/licence)
  const store = path.join(root, "node_modules/.pnpm");
  const hit = fs.readdirSync(store).filter((d) => d.startsWith(name.replace("/", "+") + "@")).sort().pop();
  if (!hit) throw new Error(`not found: ${name}`);
  return path.join(store, hit, "node_modules", name);
}

const MIT = (who) => `MIT License

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

let out = `Third-party software in StreamDL
================================

StreamDL itself is distributed under the GNU Affero General Public License,
version 3 or later (COPYING); parts from the original StreamDL by Hari Saksena
are under the GNU GPL, version 3 or later. The packages below are included in
the built extension under their own licences, reproduced here.

`;
const summary = [];
for (const [name, from, what] of BUNDLED) {
  const dir = pkgDir(name, from);
  const pj = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const lic = typeof pj.license === "string" ? pj.license : JSON.stringify(pj.license ?? pj.licenses);
  const lf = fs.readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
  let text;
  if (lf) text = fs.readFileSync(path.join(dir, lf), "utf8").trim();
  else if (lic === "MIT") {
    // the package ships no licence file (wxt, @wxt-dev/browser): standard MIT text with the package's author
    const who = typeof pj.author === "string" ? pj.author : pj.author?.name;
    if (!who) throw new Error(`no licence file and no author in ${dir}`);
    text = `(no licence file in the package; standard MIT licence text, author from package.json)\n\n` + MIT(who);
  } else throw new Error(`no licence file in ${dir}`);
  summary.push(`${name}@${pj.version}\t${lic}\t${what}`);
  out += `\n${"-".repeat(78)}\n${name} ${pj.version} (${lic})\n${what}\n${pj.homepage || ""}\n${"-".repeat(78)}\n\n${text}\n`;
}
fs.writeFileSync(path.join(root, "public/THIRD-PARTY-NOTICES.txt"), out);
console.log(summary.join("\n"));

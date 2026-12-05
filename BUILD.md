# Building StreamDL from source

These are the exact steps to rebuild the Firefox extension from the source archive
(`streamdl-<version>-sources.zip`) or a git checkout. They are written for AMO reviewers and anyone checking that the
uploaded `.xpi`/`.zip` matches the sources.

## Requirements

- Linux, macOS or Windows (tested: Ubuntu, x86_64)
- **Node.js 22** (tested with 22.22.1; `engines.node` is `>=22`)
- **pnpm 10** through corepack (ships with Node.js): `package.json` pins `"packageManager": "pnpm@10.34.9"`
- Network access to the npm registry for `pnpm install` (all dependencies come from `pnpm-lock.yaml`)

No other tools are needed for the build (no Python, ffmpeg or browser; those are only for the tests).

## Build the Firefox extension

```bash
# in the unpacked source archive or the git checkout
corepack enable                     # or prefix every pnpm call with "corepack pnpm@10.34.9"
pnpm install --frozen-lockfile      # exact versions from pnpm-lock.yaml; also runs "wxt prepare"
pnpm zip                            # = wxt zip -b firefox
```

Output:

| Path | What |
|---|---|
| `.output/firefox-mv2/` | the unpacked extension (load it in `about:debugging` > This Firefox > Load Temporary Add-on > `manifest.json`) |
| `.output/streamdl-<version>-firefox.zip` | the file uploaded to AMO |
| `.output/streamdl-<version>-sources.zip` | the source archive uploaded to AMO with it |

`pnpm build` builds `.output/firefox-mv2/` without zipping. The code is bundled by Vite (through WXT) but **not
minified** (`build.minify: false` in `wxt.config.ts`), so the shipped files can be read and diffed directly.

Without corepack/global pnpm, the same in one line each:

```bash
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm@10.34.9 install --frozen-lockfile
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm@10.34.9 zip
```

## Compare with the uploaded add-on

```bash
# uploaded.zip = the file downloaded from AMO (or .output/streamdl-<version>-firefox.zip)
mkdir uploaded && (cd uploaded && unzip -q ../uploaded.zip)
diff -r uploaded .output/firefox-mv2 && echo identical
```

(An `.xpi` signed by AMO additionally contains `META-INF/` signature files.)

The build is reproducible: the same sources and lockfile give byte-identical files in `.output/firefox-mv2`, also in
another directory (absolute paths in the unminified bundle's `//#region` comments are made relative by a small plugin
in `wxt.config.ts`). `scripts/verify-reproducible.sh` checks it: it unpacks the sources zip into a fresh directory
(default `$HOME/.cache/streamdl-repro`), installs, builds, and compares the SHA-256 of every file with the local
build and with the files inside the extension zip. Checked for 0.1.0 (26 files identical). The zip containers
themselves may differ in timestamps; compare the unpacked files.

## What is in the source archive

Everything needed to build, nothing generated: `src/`, `public/` (icons, `_locales`, licence files copied into the
extension), `wxt.config.ts`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.json`, `scripts/`,
the docs and licences. Excluded by WXT: `node_modules`, `.output`, dotfiles; excluded by our config:
`store/screenshots/`.

Third-party code in the build comes only from npm packages in `pnpm-lock.yaml`; all of them are published with their
sources (see `LICENSES/THIRD-PARTY.md`). No package is used only as minified code without sources.

## Other targets

- Chromium (MV3, not on AMO): `pnpm build:chrome` / `pnpm zip:chrome` -> `.output/chrome-mv3/`. `./build-chrome.sh`
  does the same with corepack and copies it to `../streamdl-build` for the test harness.
- Type check: `pnpm compile`.
- AMO linter: `pnpm dlx web-ext@8 lint -s .output/firefox-mv2`.
- Before a release: `pnpm release-check` (fails while the add-on id/homepage placeholders in `wxt.config.ts` or
  TODOs in `package.json` are left, or the version has no CHANGELOG entry).
- Licence notices shipped in the extension: `pnpm notices` regenerates `public/THIRD-PARTY-NOTICES.txt`;
  `public/COPYING.txt` is a copy of `COPYING`.

## Tests

Not needed for the build; they live one directory up in the development checkout (`../test_streamdl.py` for Chromium,
`../test_firefox.py` for Firefox; both are `uv` scripts that need ffmpeg/ffprobe, Playwright Chromium resp.
geckodriver + Firefox). See README.md.

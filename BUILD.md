# Building Segmentum from source

These are the exact steps to rebuild the Firefox extension from the source archive
(`segmentum-<version>-sources.zip`) or a git checkout. They are written for AMO reviewers and anyone checking that the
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
| `.output/segmentum-<version>-firefox.zip` | the file uploaded to AMO |
| `.output/segmentum-<version>-sources.zip` | the source archive uploaded to AMO with it |

`pnpm build` builds `.output/firefox-mv2/` without zipping. The code is bundled by Vite (through WXT) but **not
minified** (`build.minify: false` in `wxt.config.ts`), so the shipped files can be read and diffed directly.

Without corepack/global pnpm, the same in one line each:

```bash
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm@10.34.9 install --frozen-lockfile
COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm@10.34.9 zip
```

## Compare with the uploaded add-on

```bash
# uploaded.zip = the file downloaded from AMO (or .output/segmentum-<version>-firefox.zip)
mkdir uploaded && (cd uploaded && unzip -q ../uploaded.zip)
diff -r uploaded .output/firefox-mv2 && echo identical
```

(An `.xpi` signed by AMO additionally contains `META-INF/` signature files.)

The build is reproducible: the same sources and lockfile give byte-identical files in `.output/firefox-mv2`, also in
another directory (absolute paths in the unminified bundle's `//#region` comments are made relative by a small plugin
in `wxt.config.ts`). `scripts/verify-reproducible.sh` checks it: it unpacks the sources zip into a fresh directory
(default `$HOME/.cache/segmentum-repro`), installs, builds, and compares the SHA-256 of every file with the local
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

- Chromium (MV3, not on AMO): `pnpm build:chrome` / `pnpm zip:chrome` -> `.output/chrome-mv3/`.
- Firefox MV3 (event page, not the AMO upload): `pnpm build:firefox-mv3` / `pnpm zip:firefox-mv3` ->
  `.output/firefox-mv3/` and `segmentum-<version>-firefox-mv3.zip`. Reproducibility:
  `scripts/verify-reproducible.sh <dir> firefox-mv3` (after `pnpm zip:firefox-mv3`). Lint: `pnpm lint:amo:mv3`.
- Test builds: `./build-chrome.sh` (Chromium, into `.output/chrome-mv3/`, which `tests/test_streamdl.py` loads) and
  `./build-chrome.sh firefox` (into `.output-test/firefox-mv2/`, which `tests/test_firefox.py` makes and loads) and
  `./build-chrome.sh firefox-mv3` (into `.output-test/firefox-mv3/`, for `tests/test_firefox.py --mv3`). They
  set `STREAMDL_TEST=1`; `wxt.config.ts` turns this into the constant `__STREAMDL_TEST__`, and only then the
  background has the test control API `globalThis.__streamdl` (list, start, waitFor, scratch, history, ...). Release
  builds (`pnpm build`, `pnpm zip`, `pnpm zip:chrome`) leave the variable unset; Rollup removes the API code.
  Do not release a test build: `pnpm release-check` fails when `.output/firefox-mv2` or `.output/chrome-mv3` has it.
- Type check: `pnpm compile`.
- AMO linter: `pnpm dlx web-ext@8 lint -s .output/firefox-mv2`.
- Before a release: `pnpm release-check` (fails while the add-on id/homepage placeholders in `wxt.config.ts` or
  TODOs in `package.json` are left, the version has no CHANGELOG entry, or a build in `.output` has the test control
  API, or the AMO listing data `store/amo-metadata.json` is not valid).
- Licence notices shipped in the extension: `pnpm notices` regenerates `public/THIRD-PARTY-NOTICES.txt`;
  `public/COPYING.txt` is a copy of `COPYING`.

## CI

GitHub Actions (`.github/`), Node.js 22 and pnpm from `packageManager` through corepack:

- `ci.yml` (every push and pull request):
  - `build`: `pnpm install --frozen-lockfile`, `pnpm compile`, `pnpm zip`, `pnpm zip:chrome`, `pnpm release-check`,
    `web-ext lint --warnings-as-errors`, `pnpm notices` must not change `public/THIRD-PARTY-NOTICES.txt`,
    `scripts/verify-reproducible.sh`, `pnpm test:node` (tests of the release scripts, no network). Artifacts: the Firefox zip, the sources zip, the Chromium zip.
  - `e2e-chromium`: ffmpeg (apt), uv, Playwright Chromium, `./build-chrome.sh` (test build),
    `tests/test_streamdl.py` (headless).
  - `e2e-firefox` (may fail without failing the run): the runner's Firefox and geckodriver (path in `$GECKODRIVER`),
    `./build-chrome.sh firefox` (test build), `tests/test_firefox.py --fmt ts` and `--fmt control`.
  - `e2e-firefox-mv3` (same: may fail without failing the run): `./build-chrome.sh firefox-mv3`,
    `tests/test_firefox.py --mv3` with `--fmt ts`, `control`, `detect`, `dash` and `suspend`.
- `release.yml` (tag `v<version>`, must equal `package.json` version): the same build and checks (also the Firefox MV3
  build), then a GitHub Release with the four zips, `SHA256SUMS` and its signature `SHA256SUMS.sig`. The text of the
  release is the CHANGELOG section of the version. The job `sign` signs with a key derived from the one secret
  `SEGMENTUM_SEED` (see docs/SIGNING.md). The job `amo` submits to AMO (`web-ext sign --channel=listed --amo-metadata`)
  only when the repository variable `AMO_PUBLISH` is `true`; it decrypts the AMO key from `store/amo-credentials.enc` with
  the same seed. `sign` and `amo` run only for tags, in the environment `amo`. Steps: docs/RELEASING.md.
- `dependabot.yml`: weekly updates for the actions and the npm dependencies.

## Tests

Not needed for the build; they live in tests/ (`tests/test_streamdl.py` for Chromium,
`tests/test_firefox.py` for Firefox; both are `uv` scripts that need ffmpeg/ffprobe, Playwright Chromium resp.
geckodriver + Firefox). See README.md.

`tests/test_realsites.py` (Chromium test build, `./build-chrome.sh` first) uses real public sites and test streams.
It needs the network and the sites change, so CI does not run it; run it by hand before a release
(`tests/isolated.sh tests/test_realsites.py`, one site: `--site peertube`). Results: docs/REALSITES.md.

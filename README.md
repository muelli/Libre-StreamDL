<!--
 Copyright (C) 2026 cognizance

 This file is part of StreamDL.

 StreamDL is free software: you can redistribute it and/or modify
 it under the terms of the GNU General Public License as published by
 the Free Software Foundation, either version 3 of the License, or
 (at your option) any later version.

 StreamDL is distributed in the hope that it will be useful,
 but WITHOUT ANY WARRANTY; without even the implied warranty of
 MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 GNU General Public License for more details.

 You should have received a copy of the GNU General Public License
 along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
-->

<p align="center">
  <img src="./public/icons/icon.svg" alt="StreamDL" width="128">
</p>

<h3 align="center">
  <strong>StreamDL</strong>
</h3>

<p align="center">
  A full fledged downloader for videos and streams alike.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Firefox-WebExtension-orange?logo=firefox-browser">
  <img src="https://img.shields.io/badge/version-1.0--stable-purple">
  <img src="https://img.shields.io/badge/license-GPLv3-blue">
</p>

<p align="center">
  <a href="https://addons.mozilla.org/en-US/firefox/addon/streamdl/">
    <img src="./get-the-addon-fx-apr-2020.svg" alt="Get StreamDL" height="60">
  </a>
</p>

# Features

<p align="center">
  <img src="./docs/images/StreamDL.webp" alt="%%%EXTENSION_NAME%%% Animated Demo" width="400">
</p>

- Full fledged stream, video or subtitle download manager.
- Stream/Video Detection.
- In-Extension Stream/Video Download.
- Multi threaded Stream Downloading.
- Modern UI with Light Mode / Dark Mode support.
- Play/Pause/Stop Downloads at convenience.
- Copy Stream/Video urls for Off-Extension download with yt-dlp, ffmpeg or any other utility.
- Copy detection logs to find hidden streams
- Category or download state based filters
- FLOSS GPL-3.0

# Images

<p align="center">
  <img src="./docs/images/1.png" alt="StreamDL" width="220" style="margin: 1rem">
  <img src="./docs/images/4.png" alt="StreamDL" width="220" style="margin: 1rem">
  <img src="./docs/images/2.png" alt="StreamDL" width="220" style="margin: 1rem">
  <img src="./docs/images/3.png" alt="StreamDL" width="220" style="margin: 1rem">
</p>

# Development

### Requirements

- **PNPM**
- **Waterfox** (Used for testing: Can be set with `FIREFOX_BIN` enviroment variable)
- **Vscode** (Optional)

#### Setting testing browser

Defaults to firefox. Set `FIREFOX_BIN` enviroment variable to set browser to a specific browser.

#### Strarting Live Server

    pnpm dev

Logs are stored in .wxt/wxt.log

#### Building

    pnpm build

#### Creating Zip

    pnpm zip

### Finding streams or videos on unsupported urls

- Open video in browser
- Use **Copy Logs Button** near **Clear Button** on top right to copy web request logs to clipboard
- Paste logs in a text editor and look for video/stream request url

### Adding new detection methods for found requests

- Add detection condition to `detectFiletype()` in `background.ts`.
- If detected stream/video/subtitle or any other format requires different downloading logic it will need a new `FileTypes`.

### Adding new download type for found requests

- To add support for a new format (something that requires different download logic), add a new filetype in `FileTypes.ts` and add a loader for it that `extends` `Loader` from `Loader.ts`
- Loader should be able to start, pause, stop, process and complete download.

# Permissions

    "webRequest": For detecting streams, videos or subtitles
    "tabs": For detecting name and categorizing by active tab
    "storage": For saving settings or downloads
    "downloads": For saving downloads
    "notifications": For showing notifications

# License

Licensed under the **GNU General Public License v3.0**.

`COPYING` file associated.

# Support

Suggestion for new features are always welcome, and bug reports are really helpful.

If requesting support for any new website please include video url in issue description too.

- Issue Boards: <a href="https://gitlab.com/Antiquete/streamdl/-/issues">https://gitlab.com/Antiquete/streamdl/-/issues</a>
- Contact Me: <a href="mailto:antiquete@proton.me">antiquete@proton.me</a>

If you find my extension useful, consider supporting me

<a
    href="https://ko-fi.com/M4M8CX3K9"
    target="_blank" style="width:100%; display:flex; align-items:center; justify-content:center;"><img
    height="36"
    style="border: 0px; height: 36px;"
    src="https://storage.ko-fi.com/cdn/kofi6.png?v=6"
    border="0"
    alt="Buy Me a Coffee at ko-fi.com"
/></a>

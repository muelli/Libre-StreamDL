<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright (C) 2026 Tobias Mueller -->

# Firefox for Android

Status (2026-12-08): the Firefox build (MV2) is prepared for Firefox for Android (Fenix) 142 and later. It ran in an
emulator with Firefox for Android 162 (see "Tested on" below). Nobody has run it on a real phone yet. The manual check
at the end is still open for the parts that an emulator cannot show.

AMO accepts MV2 add-ons for Firefox for Android. The manifest already has `browser_specific_settings.gecko_android`
with `strict_min_version` 142 (the first version with `data_collection_permissions`). No other manifest change is
necessary: the APIs that Android does not have are optional in the code, and the permissions stay the same.

## How the code handles a missing API

`src/js/caps.ts` looks at the API object (`browser.contextMenus`, `browser.downloads.show`, ...) at the time of the
call. The code never reads the user agent. When an API is missing, the feature that needs it does not show, and
nothing throws. Test builds can remove APIs with a stored switch (`__streamdl.setMissing([...])`); the tests use it to
simulate Firefox for Android in Chromium and in desktop Firefox. A new background page reads the switch before it
makes the menus, so a restart with the switch on is the same as a start on Android.

## API audit

Source: MDN browser-compat-data 8.1.12 (npm `@mdn/browser-compat-data`, `webextensions.api`), version for
`firefox_android`. "Ours" is what the add-on does.

| API | Android (BCD) | Ours |
|---|---|---|
| `webRequest` `onBeforeRequest`, `onBeforeSendHeaders`, `onHeadersReceived`, `onResponseStarted`, `onErrorOccurred` | yes (48) | used as on desktop. `details.fromCache` of `onHeadersReceived` is not there on Android; we read it only for a log line. |
| `webRequestBlocking` | yes | not used |
| `declarativeNetRequest` session rules | yes (113) | Chromium build only. Firefox sends the `referrer` of `fetch` itself. |
| `storage.local`, `storage.onChanged` | yes (48) | used as on desktop (settings, history, rules) |
| `tabs.query`, `get`, `create`, `sendMessage`, `onUpdated`, `onRemoved` | yes (54) | used as on desktop |
| `runtime.connect`, `onConnect`, `onMessage`, `getURL`, `getManifest` | yes | used as on desktop |
| `runtime.openOptionsPage` | yes (57) | the gear button in the popup; the options open in a tab (`open_in_tab`) |
| `i18n.getUILanguage` | yes | used, with a fallback to `navigator.language` |
| `browserAction` `setBadgeText`, `setBadgeBackgroundColor`, `setPopup`, `getPopup`, `onClicked`, `openPopup` | yes (79) | used. Android shows the button in the main menu, not in a toolbar. |
| `contextMenus` / `menus` | **no** | `setupMenus` makes no entry; the setting "Show Segmentum in the context menu" hides. "Download all videos on this page" stays in the popup. |
| `commands` (keyboard shortcuts) | **no** | no listener; the shortcut list and its button in the options hide |
| `windows.create` | **no** | "open the list" without a user action opens `popup.html?tab=<id>` in a tab instead of a small window |
| `downloads` (all functions) | **no** (removed in 79: Fennec only). In Firefox 162 the namespace exists, but its functions are stubs (see below). | see "Saving files" below |
| `downloads.download` `saveAs` | no | when the browser refuses `saveAs`, the file is saved without the dialog |
| `downloads.show`, `downloads.open`, `downloads.search` | no | "Show file" (popup, history) and "Open" (history) hide when the function is missing |
| `offscreen` | no (Chromium only) | not used in the Firefox build |
| OPFS `navigator.storage.getDirectory`, `FileSystemSyncAccessHandle` in workers | Gecko feature (Firefox 111), not an extension API | used as on desktop for the scratch files. To check on a phone (low disk space, private browsing). |
| `URL.createObjectURL` on a File in the background page | Gecko feature | used as on desktop; the URL goes to the save page instead of `downloads.download` |
| options page (`options_ui`, `open_in_tab`) | yes (57) | `open_in_tab`: a tab, also on Android |

Found on desktop Firefox while doing this: `downloads.open` is missing in our Firefox build (it needs the
`downloads.open` permission, which we do not ask for). The "Open" button in the history was therefore never working
there; now it does not show (Chromium had it hidden already).

## Saving files without the downloads API

MDN lists no `downloads` API for Firefox for Android after Fennec. If `browser.downloads.download` is missing, the
background opens a tab with the extension page `save.html`. It shows the file name and one large "Save file" link
(`<a href="blob:..." download="<name>">`). A tap on it is a user action, so the browser saves the Blob in its own
download folder. The engine keeps the scratch file until that tab closes (or 10 minutes after the tap), then
removes it and marks the item COMPLETED. A tab closed without a tap marks the item FAILED with "not saved: the save
page was closed before the file was saved"; Retry starts it again. The folder inside the download folder and "Ask
where to save each file" do not apply then and hide in the options; the options show a short hint instead.
The rules export in the options uses the same kind of link.

If a phone does have a working `downloads.download` (a newer Firefox for Android could add it), the normal path is used.

Firefox for Android 162 has `browser.downloads` with `download`, `show` and more, but `downloads.search` fails with
"Not implemented", `downloads.show` too, and `downloads.download` never answers (no file, no error). A test for the
function names would take the stub for a real API, and the item would stay on "Saving the file" for ever. So
`probeDownloads` in `caps.ts` calls `downloads.search` once when a page starts. The error "Not implemented" makes
the whole `downloads` API count as missing. The popup and the options probe too, so they hide the same parts.

## Layout

The popup and the options have a phone layout for viewports narrower than the 460 px desktop popup, and for touch
screens (`(hover: none) and (pointer: coarse)`): full width, the view tabs in their own row, pickers that wrap,
touch targets of at least 44 x 44 px, no horizontal scrolling. Firefox for Android shows the popup as a page of the
screen width.

## What the tests check (no phone)

- `tests/test_streamdl.py --only-mobile` (Chromium, also part of the full run): popup ("This tab", batch bar,
  "Download from URL", rename, "All" with pickers and preview, "Downloads", "History") and options (with a long
  hide rule) at 360 x 740 with touch emulation: no horizontal overflow, every visible control at least 44 x 44 px
  (DOM measurement); screenshots in `tests/.shots/` (not committed). With `contextMenus`, `commands`, `windows`
  and `downloads` removed: no menu entry, no shortcut, no error; the options hide the parts; the popup hides "Show
  file"/"Open"; "open the list" opens a tab; the save page saves the file on a tap (ffprobe of the file), the item
  completes when the tab closes and fails when it closes without a tap; the switch survives a background restart.
- `tests/test_firefox.py --fmt control`: popup and options in a 360 px frame in Firefox (no overflow, 44 px
  targets); the switch removes `contextMenus`, `commands`, `windows` in the Firefox background page without errors.

## Tested on (emulator)

2026-12-08. Firefox for Android 162.0 (release APK `fenix-162.0.multi.android-x86_64.apk` from
archive.mozilla.org, signed by Mozilla; Mozilla publishes no SHA256SUMS for Fenix, so the signing certificate was
checked with `apksigner`), Android 15 AVD (`android-35` default image, x86_64, Pixel 6 screen 1080 x 2400, 3 GB RAM,
host GPU), test build (`./build-chrome.sh firefox`) installed as a temporary add-on with
`web-ext run -t firefox-android` after "Remote debugging via USB" was on. The page was served on the host
(`python3 -m http.server`, `adb reverse tcp:8000 tcp:8000`, `http://localhost:8000/`). The control API was read over
the debugger socket (`adb forward`, Firefox remote debugging protocol).

| Check | Result |
|---|---|
| Start, `__streamdl.caps()` | no error. `contextMenus`, `commands`, `windows` false. `downloads`: the namespace is there but a stub, see above; now counted as missing. |
| Detection of a `<video src>` mp4 | works; the main menu entry shows the badge "1"; "This tab" shows the item (so `tabs.query({active, currentWindow})` is right on Android) |
| Popup (opened from main menu, Extensions, Segmentum) | a full screen page; fits the width, no sideways scrolling, tabs "This tab / All / Downloads / History" in one row, buttons large |
| Options (gear button) | open in a tab; fit the width; hint "no downloads API" shows; no context menu or shortcut setting |
| Plain mp4 download (625 kB) | with the probe: save tab opens, "Save file" opens the Firefox dialog "Download file?", the file is in `/sdcard/Download`, byte for byte the same as the source; closing the tab completes the item and writes the history entry |
| HLS download (one TS segment, mp4 output) | remux works in the engine; the saved file is h264 + aac, 6 s (ffprobe) |
| Before the probe was added | the item stayed on "Saving the file" for ever, no save tab, no file, no error (bug, fixed) |

Notes from the run:

- The save tab opens behind the popup, which is a full screen page. The item now says: open the tab "Save the file"
  and tap "Save file". Closing the popup (back arrow) shows the save tab.
- Firefox shows its notification permission dialog after the first download; it is not ours.
- Dev workflow only: when a temporary add-on with the same version is installed again, Firefox for Android can
  keep the old `_locales` from its startup cache. A new message then shows its key. A new version number or an empty
  `startupCache` in the profile (`adb root`, emulator only) fixes this. A release update changes the version.
- The emulator crashes with `-gpu swiftshader_indirect` and with `-gpu guest` when Firefox starts; `-gpu host` with
  a window is stable.

Still needs a real phone: touch scrolling and the feel of the 44 px targets, the preview player with real codecs,
memory with a 300 MB or larger stream on 3-4 GB RAM (the emulator had 3 GB but was idle otherwise), killing of
Firefox in the background (check 12), the Android download folder UI of a vendor ROM, private browsing, and
DASH and AES streams (not tried in the emulator; the engine code is the same as on desktop).

## Manual check on a phone

Install:

1. Firefox for Android 142 or later (release or Nightly). For a local build: on the phone enable USB debugging
   and in Firefox "Settings, Remote debugging via USB". On the computer: `pnpm build`, then
   `pnpm dlx web-ext@8 run -t firefox-android -s .output/firefox-mv2 --adb-device <id> --firefox-apk org.mozilla.firefox`
   (`adb devices` gives the id). Or, once published, install from addons.mozilla.org.
2. A test build (`./build-chrome.sh firefox`, `.output-test/firefox-mv2`) has the control API; the console of
   `about:debugging` (desktop, over USB) can call `__streamdl.caps()` in the background page.

Checks, each with the expected result:

| # | Step | Expected |
|---|---|---|
| 1 | Main menu, Add-ons: Segmentum is there; open the background console in `about:debugging` and run `__streamdl.caps()` (test build) | no error at start; `contextMenus`, `commands`, `windows` false. Note the value of `downloads`. |
| 2 | Open a page with a video (for example a media.ccc.de talk, Wikimedia Commons file page) and play it | the Segmentum entry in the main menu shows a badge with the number of items |
| 3 | Tap Segmentum in the main menu | the list opens; it fits the screen width, no sideways scrolling, buttons easy to tap; "This tab" shows the page's items (if it shows nothing, note what "All" shows) |
| 4 | Change quality, audio and output pickers; tap Preview | the pickers open the Android chooser; the preview plays inside the list |
| 5 | Tap Download on a short video (under 50 MB) | progress, speed and time left update; at the end either the browser downloads the file directly (`downloads` true) or a tab "Save the file" opens |
| 6 | On the save page tap "Save file" | Firefox shows its download message; the file is in the Downloads folder with the shown name and plays in a video player; close the tab: the item is "Completed" |
| 7 | Start a download, close the save tab without tapping | the item is "Failed" with "the save page was closed"; Retry works |
| 8 | Options (gear button) | settings fit the screen; no context menu switch, no shortcut list; the hint about the missing downloads API shows when `downloads` is false |
| 9 | Option "A click on the toolbar button: Downloads the only item", page with one video, tap Segmentum in the menu | the download starts without the list |
| 10 | History view | entries listed; no "Show file"/"Open" when the API is missing; "Download again" works |
| 11 | Memory: on a phone with 3-4 GB RAM, download a 300-500 MB stream; watch `about:memory` or Android "Running services" | the download completes; Firefox is not killed; note the peak memory |
| 12 | During a long download, switch to another app for 2 minutes, then come back | the download continues, or the item shows "Interrupted" with Retry (no silent loss) |
| 13 | List page (a channel with links to video pages that build their video in script): tap "Find all videos" | a page without media in its text opens in a background tab and closes again after at most 15 s, and its media become items; if Firefox for Android does not load background tabs, the entry says "nothing found" (switch off the option "Open list page links in a background tab when needed") |

Report the results (and the values of `__streamdl.caps()`) in an issue.

## Known risks

- Memory: a remux keeps about 450-650 MB peak on desktop for a 300 MB download. Phones with little RAM can kill the
  Firefox content or main process; the download then shows "Interrupted". Lower "Parallel connections per download"
  and "Downloads at the same time" on such phones.
- Background killing: Android can stop Firefox while it is not in front. The background page and its download stop
  too; after a restart the item is "Interrupted" and Retry starts it from zero (no resume, as on desktop).
- List pages in a background tab: the code calls `tabs.create({ active: false })` (supported on Android since 54). A
  rejected call or a page that does not load gives "nothing found". Android may not load a background tab until it is
  in front, and a new tab can show in the tab list for a moment. Not tried on a phone (check 13).
- Scratch space: the scratch files are in the extension's private storage (OPFS). A full phone storage fails the
  download with a write error.
- Downloads folder naming: without the downloads API the name comes from the link's `download` attribute; the
  browser can change characters or add a number. The folder inside the download folder is not applied.
- Save page: the file stays in the scratch until the save tab closes or 10 minutes after the tap. A very slow copy of
  a very big file (more than 10 minutes) could be cut.
- "This tab": the popup asks `tabs.query({active, currentWindow})`. If Firefox for Android answers with a different
  tab, "This tab" is empty and the items are in "All" (check 3).

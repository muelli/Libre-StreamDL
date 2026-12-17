# AMO listing (addons.mozilla.org)

Text to paste into the AMO developer hub when submitting. Fields marked TODO need the maintainer's decision.

## Basics

| Field | Value |
|---|---|
| Name | Segmentum (slug `segmentum`) |
| Add-on URL (slug) | `segmentum` |
| Add-on id | `segmentum@muelli.github.io` (permanent) |
| Version | 0.1.0 |
| Categories (Firefox) | Download Management; Photos, Music & Videos |
| Tags | download, video, stream, hls, m3u8, dash, mpd, downloader, media, mp4, mkv |
| Licence | GNU Affero General Public License v3.0 (AGPL-3.0-or-later) |
| Privacy policy | paste PRIVACY.md (AMO wants a policy text when an add-on makes network requests; it collects nothing) |
| Homepage | https://github.com/muelli/segmentum |
| Support site | https://github.com/muelli/segmentum/issues |
| Support e-mail | leave empty (optional; the issue tracker is the support channel) |
| Firefox for Android | tick only after the phone checklist in docs/ANDROID.md passed (code is prepared, not tried on a phone) |
| Requires payment / experimental | no / no |
| Source code upload | yes: `.output/segmentum-0.1.0-sources.zip` (Vite/WXT bundling; see BUILD.md) |

## Summary (EN, max. 250 characters)

Find the videos and streams a page plays and save them as MP4, MKV or audio only: HLS (.m3u8), DASH (.mpd) and plain
files. Choose quality, audio and subtitles, record live streams. No tracking, no DRM circumvention. Free software (AGPL).

## Zusammenfassung (DE, max. 250 Zeichen)

Findet Videos und Streams einer Seite und speichert sie als MP4, MKV oder nur den Ton: HLS (.m3u8), DASH (.mpd) und
Dateien. Qualität, Tonspur und Untertitel wählbar, Live-Aufnahme. Kein Tracking, keine DRM-Umgehung. Freie Software (AGPL).

## Description (EN)

Segmentum detects the media a web page loads (HLS playlists, DASH manifests, MP4/WebM/MP3 and other files, also
`<video>` and `<audio>` elements and links to media files) and lists them per tab in the toolbar popup. One click
saves a video as a single MP4 or MKV file, or only its sound.

**What it does**
- HLS (.m3u8): all qualities and audio tracks of a master playlist as one entry; MPEG-TS and fMP4; AES-128
  encrypted streams whose key is an ordinary URL in the playlist; byte ranges; discontinuities.
- DASH (.mpd): SegmentTemplate, SegmentTimeline, SegmentList, SegmentBase; several periods; separate audio.
- Live streams (HLS and DASH): recorded until the stream ends or you press Stop.
- Subtitles (HLS WebVTT; DASH WebVTT and TTML) embedded as a text track (VLC, mpv, QuickTime).
- Output as MP4 or MKV (MKV holds all codecs, e.g. VP9 and Opus), or audio only (.m4a, .mp3, .mka): a separate audio
  track is downloaded without the video. Nothing is re-encoded.
- Long videos: segments are stored temporarily and remuxed in pieces, so memory use does not grow with the length.
- Progress in bytes and time with speed and time left; pause, resume, cancel, retry with the error cause.
- Rename, copy or open the media URL (e.g. for yt-dlp or ffmpeg), download all, parallel downloads queue.
- Options: sub-folder, ask where to save, file name template, output format, number of parallel downloads, minimum
  file size.
- Thumbnails (from what the page already loaded, never fetched again) and a short preview of the chosen quality in
  the popup.
- Context menu, keyboard shortcuts (Alt+Shift+S/L/D/P) and an optional quick download: a click on the toolbar
  button downloads the only video of the tab.
- Light and dark theme; English and German.

**What it does not do**
- No DRM: streams protected with Widevine, PlayReady, FairPlay or SAMPLE-AES are marked "DRM" and not downloaded.
  Nothing is circumvented.
- No data collection, no telemetry, no ads. The extension only talks to the media servers of the pages you visit
  (to read playlists and download what you choose).

**Permissions**
- Access your data for all websites: to see which media files pages load and to download them from their servers.
- Downloads: to save the finished file and show it.
- Context menu (no prompt): "Download this video", "Download all videos on this page" and "Open Segmentum list" when
  you right-click a page, a video or a link. Can be switched off in the options.

Please respect copyright and the terms of the sites you use; download only what you are allowed to.

Origin: a fork of StreamDL by Hari Saksena (Antiquete), GPL-3.0-or-later, https://gitlab.com/Antiquete/streamdl.
Source code and bug reports: https://github.com/muelli/segmentum.

## Beschreibung (DE)

Segmentum erkennt die Medien, die eine Webseite lädt (HLS-Playlists, DASH-Manifeste, MP4/WebM/MP3 und andere Dateien,
auch `<video>`- und `<audio>`-Elemente und Links auf Mediendateien) und listet sie pro Tab im Popup der
Symbolleiste. Ein Klick speichert ein Video als eine MP4- oder MKV-Datei oder nur seinen Ton.

**Was es kann**
- HLS (.m3u8): alle Qualitäten und Tonspuren einer Master-Playlist als ein Eintrag; MPEG-TS und fMP4; mit AES-128
  verschlüsselte Streams, deren Schlüssel eine normale URL in der Playlist ist; Byte-Ranges; Diskontinuitäten.
- DASH (.mpd): SegmentTemplate, SegmentTimeline, SegmentList, SegmentBase; mehrere Perioden; getrennter Ton.
- Live-Streams (HLS und DASH): Aufnahme bis zum Ende des Streams oder bis „Stopp“.
- Untertitel (HLS WebVTT; DASH WebVTT und TTML) als Textspur in der Datei (VLC, mpv, QuickTime).
- Ausgabe als MP4 oder MKV (MKV nimmt alle Codecs auf, z. B. VP9 und Opus) oder nur Ton (.m4a, .mp3, .mka): eine
  getrennte Tonspur wird ohne das Video heruntergeladen. Nichts wird neu kodiert.
- Lange Videos: Segmente werden zwischengespeichert und stückweise zu einer Datei zusammengesetzt; der Speicherbedarf wächst
  nicht mit der Länge.
- Fortschritt in Bytes und Zeit mit Geschwindigkeit und Restzeit; Pause, Fortsetzen, Abbrechen, Wiederholen mit
  Fehlerursache.
- Umbenennen, Medien-URL kopieren oder öffnen (z. B. für yt-dlp oder ffmpeg), alle herunterladen, Warteschlange.
- Einstellungen: Unterordner, Speicherort erfragen, Dateinamen-Vorlage, Ausgabeformat, parallele Downloads,
  Mindestgröße.
- Vorschaubilder (aus dem, was die Seite schon geladen hat, nie neu abgerufen) und eine kurze Vorschau der gewählten
  Qualität im Popup.
- Kontextmenü, Tastenkürzel (Alt+Umschalt+S/L/D/P) und ein optionaler Schnell-Download: ein Klick auf die
  Schaltfläche lädt das einzige Video des Tabs herunter.
- Helles und dunkles Design; Deutsch und Englisch.

**Was es nicht tut**
- Kein DRM: mit Widevine, PlayReady, FairPlay oder SAMPLE-AES geschützte Streams werden als „DRM“ markiert und nicht
  heruntergeladen. Es wird nichts umgangen.
- Keine Datensammlung, keine Telemetrie, keine Werbung. Die Erweiterung spricht nur mit den Medienservern der
  besuchten Seiten (Playlists lesen, Ausgewähltes herunterladen).

**Berechtigungen**
- Auf Ihre Daten für alle Websites zugreifen: um zu sehen, welche Mediendateien Seiten laden, und sie von deren
  Servern herunterzuladen.
- Downloads: um die fertige Datei zu speichern und anzuzeigen.
- Kontextmenü (ohne Abfrage): „Dieses Video herunterladen“, „Alle Videos dieser Seite herunterladen“ und
  „Segmentum-Liste öffnen“ beim Rechtsklick auf eine Seite, ein Video oder einen Link. In den Einstellungen abschaltbar.

Bitte beachten Sie Urheberrecht und Nutzungsbedingungen der Seiten; laden Sie nur herunter, was Sie dürfen.

Herkunft: ein Fork von StreamDL von Hari Saksena (Antiquete), GPL-3.0-or-later, https://gitlab.com/Antiquete/streamdl.
Quellcode und Fehlermeldungen: https://github.com/muelli/segmentum.

## Release notes 0.1.0

See CHANGELOG.md, section "Release notes (for AMO)".

## Notes to reviewer (AMO "Notes to Reviewer" field)

```
Build: Node.js 22, pnpm 10.34.9 via corepack. In the unpacked sources zip:
  corepack enable && pnpm install --frozen-lockfile && pnpm zip
Output: .output/firefox-mv2 (identical to the uploaded zip's files). Details in BUILD.md.
The sources also build a Firefox MV3 variant (pnpm zip:firefox-mv3, an event page). It is not part of this upload;
the listed add-on is the MV2 build.
The code is bundled with Vite (WXT) but not minified. Third-party code: npm packages from
pnpm-lock.yaml only (mediabunny MPL-2.0 for MP4 muxing, m3u8-parser Apache-2.0, ...),
listed in LICENSES/THIRD-PARTY.md.
Permissions are explained in PERMISSIONS.md. contextMenus only adds three entries to the
context menu (download this video or link, download all of the page, open the list); the
click gives the element/link URL, nothing else is read. No remote code, no data collection;
network requests only to media URLs referenced by the visited page (PRIVACY.md).
DRM-protected streams (EME, Widevine/PlayReady/FairPlay, SAMPLE-AES, DASH ContentProtection)
are detected and refused; nothing is circumvented.
save.html is used only when the browser has no downloads API (Firefox for Android): it shows
a link to the finished file (a blob: URL of the extension), the user taps it to save the file.
The automated tests use a control API (globalThis.__streamdl) that exists only in test builds
(STREAMDL_TEST=1); this release build does not contain it (pnpm release-check verifies this).
To test: open a page with an HLS stream, e.g. a test stream from https://test-streams.mux.dev/
(public HLS test streams by Mux), click the toolbar icon, press Download.
```

TODO: check that the test-stream page above is still online before pasting, or name another public HLS test page.

## Screenshots

In `store/screenshots/` (PNG, 1280x800). Made from the Chromium test run against local fixtures (hence the test file
names) and composed by `scripts/store-screenshots.py`:
`STREAMDL_SHOTS=$HOME/.cache/streamdl-shots tests/test_streamdl.py && scripts/store-screenshots.py`. The popup is the
same HTML/CSS in Firefox.

| File | Caption (EN) | Caption (DE) |
|---|---|---|
| `1-popup-streams.png` | Found streams with quality and audio choice; DRM is only marked | Gefundene Streams mit Qualitäts- und Tonauswahl; DRM wird nur markiert |
| `2-popup-progress.png` | Progress in bytes and time, pause and cancel | Fortschritt in Bytes und Zeit, Pause und Abbrechen |
| `3-popup-dark.png` | Follows the system's dark mode | Folgt dem dunklen Design des Systems |
| `4-popup-error.png` | Errors with the cause and a Retry button | Fehler mit Ursache und „Wiederholen“ |
| `5-options.png` | Options: folder, file name template, parallel downloads | Einstellungen: Ordner, Dateinamen-Vorlage, parallele Downloads |

Optional improvement before submitting: screenshots on a real (freely licensed) video page with realistic names.

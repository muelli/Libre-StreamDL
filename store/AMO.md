# AMO listing (addons.mozilla.org)

The listing text is data in `store/amo-metadata.json`. It is the only copy: change the text there and nowhere else.
The release job reads it, adds the release notes (from `CHANGELOG.md`, part "Release notes (for AMO)") and the privacy
policy (`PRIVACY.md`), and gives it to `web-ext sign --amo-metadata`. See [docs/RELEASING.md](../docs/RELEASING.md).

| Field in the file | Content |
|---|---|
| `name`, `summary`, `description` | English (`en-US`) and German (`de`). Name 50, summary 250 characters at most |
| `categories`, `tags` | Download Management; Photos, Music & Videos; 11 tags |
| `homepage`, `support_url` | the repository and its issue tracker |
| `version.custom_license` | AGPL-3.0-or-later (AMO has no ready-made AGPL entry, so the text names the licence and links to it) |
| `version.approval_notes` | notes for the AMO reviewers (build steps, permissions, test stream) |
| `requires_payment`, `is_experimental` | `false`, `false` |
| `version.release_notes`, `privacy_policy` | not in the file: added from `CHANGELOG.md` and `PRIVACY.md` by `scripts/amo-metadata.mjs` |

Check the file: `node scripts/amo-metadata.mjs --check` (CI and `pnpm release-check` run it). Show the final JSON of a
version: `node scripts/amo-metadata.mjs v0.1.0`.

## What AMO does with it

- The first submission of a new add-on creates the listing. `web-ext sign --channel=listed` needs the metadata for that
  first version. Later versions only add a version; the listing text then stays as it is on AMO.
- To change the listing text of an add-on that exists, edit it on the AMO developer hub, or use the AMO API.
  `--amo-metadata` is used for new versions (release notes, notes for the reviewers) and for the first submission.
- AMO may not take `privacy_policy` and `support_url` from the create request (the documented create fields do not list
  them). If the listing misses them after the first submission, paste the text of `PRIVACY.md` and the support URL on the
  developer hub once.

## Left to do by hand

- Screenshots: upload the files below on the developer hub (the API does not take them through web-ext).
- Firefox for Android: tick only after the phone checklist in `docs/ANDROID.md` passed.
- The Mozilla account steps: developer agreement, the API key (see `docs/RELEASING.md`).
- Check that the test stream named in `version.approval_notes` is still online before a release.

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

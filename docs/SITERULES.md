<!--
 Copyright (C) 2026 Tobias Mueller

 This file is part of StreamDL.

 SPDX-License-Identifier: AGPL-3.0-or-later
-->
# Per-site rules

Most sites need no rule: StreamDL finds what the page plays on the network and in the page. A rule helps when a site
has a better title than its tab title, offers one video in many files, links media without a media extension,
shows previews that are not videos, or wants a different Referer.

Rules are data in [`src/sites.ts`](../src/sites.ts) (array `SITES`): strings and regular expressions, no code for a
site. They ship with the extension. StreamDL never fetches rules or code from a server.

`src/siterules.ts` is a different list: it maps responses (Content-Type, URL) to a loader. Do not put site rules there.

## Format

```ts
{
  id: "example",                       // short name; logs and tests use it
  hosts: ["example.org"],              // page hosts; "example.org" also matches www.example.org, cdn.example.org
  paths: ["/videos/"],                 // optional: the page path starts with one of these
  meta: ["og:platform", "PeerTube"],   // instead of hosts: a meta tag (name or property, content) on any host
  referer: "origin",                   // Referer of our media requests: "page" (default), "origin", "none"
  include: ["/stream/\\d+$"],          // links that are media without a media extension
  ignore: ["/previews/"],              // media URLs that are never listed or requested by StreamDL
  title: { selector: "h1.title", meta: "og:title", strip: " \\| Example$" },
  group: { key: "/video/(\\d+)/", label: "/(\\d+p)\\.mp4$" },
  maxLinks: 500,                       // more media links for list pages (default 30)
  captions: {                          // subtitle files that a JSON API lists (PeerTube)
    page: "/w/([\\w-]+)", api: "/api/v1/videos/$1/captions",
    list: "data", url: "captionPath", lang: "language.id", label: "language.label"
  }
}
```

All fields except `id` are optional. A rule needs `hosts` or `meta`. The first rule that matches the page applies.
Regular expressions are JavaScript syntax in a string (escape `\` as `\\`), matched without case. A bad expression
never matches; it does not break detection.

| Field | Where it applies | What it does |
|---|---|---|
| `hosts`, `paths` | content script and background | match the page URL (for "Download from URL": the media URL) |
| `meta` | content script | matches `<meta name=...>` or `<meta property=...>` of the page; for software on many hosts |
| `referer` | engine requests | `origin` sends only `https://host/`; `none` sends no Referer |
| `include` | link scan | links whose URL matches are reported as media; the size check (HEAD) drops web pages |
| `ignore` | link scan, media elements, network | the URL is never listed or requested by StreamDL |
| `title` | file name `{title}` | text of the first element of `selector`, else the meta content; `strip` removes matches |
| `group.key` | plain files | files of one tab whose URLs give the same key (all capture groups) are one item; each file is one quality |
| `group.label` | plain files | the first capture group names the quality; without it the height and type in the URL, else the file name |
| `maxLinks` | link scan | most media links that the page can list |
| `captions` | engine, after the item is read | `page` (regular expression on the page path; group 1 is `$1`) gives the API URL `api` (relative to the page). The JSON at `list` (dotted path) is an array. Each entry is a WebVTT file (`url`) with a language (`lang`) and a name (`label`), offered as a subtitle. A language that the item has already is skipped. A failed request only means no extra subtitles |

Group keys apply to the URL without query and fragment. Video and audio files never share an item, even with the
same key. Two files with the same file name in one group are one file (mirrors).

Without a rule StreamDL still groups the `<source>` list of one `<video>` (each source is a quality, named by its
`title`, `label`, `data-transcodekey` or `data-height` and its type), and it lists a file only once when it is seen as a
link and as a redirected request.

## Shipped rules

| Rule | Checked with | What it does |
|---|---|---|
| `commons` | commons.wikimedia.org/wiki/File:Cat_behaviour_-_self-grooming.webm | title from the heading without "File:" and extension; transcodes (`/transcoded/.../<file>.<key>`) and the original are one item, qualities named by the transcode key |
| `archive.org` | archive.org/details/DuckandC1951 | title from the item name; `<name>.mp4`, `<name>_512kb.mp4`, `<name>.ia.mp4`, `<name>.ogv`, audio `<name>_64kb.mp3` and `<name>.ogg` (also from mirrors `/<n>/items/<id>/`) are one item; download pages (`/download/<id>/`) list up to 500 files |
| `media.ccc.de` | media.ccc.de/v/fsck-2026-160-... | `h264-hd`, `h264-sd`, `webm-hd`, `webm-sd` of one talk (also from mirrors) are one item; `mp3` and `opus` are one audio item; CDN folder lists up to 500 files |
| `peertube` | peertube.tv (meta `og:platform` = PeerTube) | the fMP4 files that the P2P loader fetches for HLS are never items; the WebVTT captions of the API (`/api/v1/videos/<id>/captions`) are offered as subtitles |

Other sites are for the maintainer to add, with free or public content to test them.

## Add a rule

1. Open the site with the test build (`./build-chrome.sh`, load `.output/chrome-mv3`) and look at the trace:
   `await __streamdl.logs(500)` in the service worker console. `LISTING`, `SKIP` and `GROUP` lines show what
   detection found.
2. Add the rule to `SITES` in `src/sites.ts`. Keep it small: only the fields that fix a problem.
3. Check the regular expressions on real URLs of the site, without the network, in the service worker console of the
   test build: `__streamdl.siteRule(pageUrl, mediaUrl)` gives `{ id, groupKey, label }`. Two derivatives of one
   video must give the same `groupKey`; another video must give a different one.
4. Add these URLs to the case list "site rules: shipped rules on known URLs" in `tests/test_streamdl.py`
   (`sites_sections`), and run `./build-chrome.sh && tests/isolated.sh tests/test_streamdl.py --only-sites`.
5. If the site has free or public content, add it to `SITES` in `tests/test_realsites.py` and run
   `tests/isolated.sh tests/test_realsites.py --site NAME`. Record the result in [REALSITES.md](REALSITES.md).
6. Add a row to "Shipped rules" above.

The rule mechanism itself has a test rule for local pages (`TEST_SITES` in `src/sites.ts`, only in test builds):
`tests/test_streamdl.py --only-sites` checks title, include, ignore, Referer, groups, the meta match and list pages.

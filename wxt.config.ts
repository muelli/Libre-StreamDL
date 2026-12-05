/**
 * Copyright (C) 2026 cognizance
 * Copyright (C) 2026 Tobias Mueller
 *
 * This file is part of StreamDL.
 *
 * SPDX-License-Identifier: GPL-3.0-or-later AND AGPL-3.0-or-later
 *
 * Upstream notice:
 *
 * StreamDL is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * StreamDL is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
 *
 * The modifications by Tobias Mueller (2026) are free software: you can
 * redistribute and/or modify them under the terms of the GNU Affero General
 * Public License as published by the Free Software Foundation, either version 3
 * of the License, or (at your option) any later version.
 *
 * Section 13 of the GNU GPL v3 permits combining this file with work licensed
 * under the GNU AGPL v3. StreamDL as a whole is distributed under the GNU Affero
 * General Public License, version 3 or later (see COPYING). The upstream parts of
 * this file remain available under the GNU GPL, version 3 or later (see
 * LICENSES/GPL-3.0-or-later.txt).
 */

import fs from "fs"
import { defineConfig } from 'wxt';
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import path from "path";
import pkg from './package.json';

const browser = process.env.WXT_BROWSER || "firefox";

// ---------------------------------------------------------------------------------------------------------------
// TODO(release): HOMEPAGE is still a placeholder - choose it before the first upload to addons.mozilla.org (see BUILD.md, AMO.md).
// The add-on id can never be changed once a version is uploaded to AMO. Use a domain or e-mail-like id you control,
// e.g. "streamdl@your-domain.example". `pnpm release-check` fails while a placeholder is left.
const GECKO_ID = "{7f0781d3-3d38-4955-b752-6a28af24bb95}";   // permanent once uploaded to AMO; a UUID needs no domain
const HOMEPAGE = "https://PLACEHOLDER-CHOOSE-HOMEPAGE.invalid/streamdl";
const AUTHOR = "Tobias Mueller";
// ---------------------------------------------------------------------------------------------------------------
const profilePath = ".wxt/profile";

if (!fs.existsSync(profilePath)) {
    fs.mkdirSync(profilePath, { recursive: true });
}

// See https://wxt.dev/api/config.html
export default defineConfig({
    entrypointsDir: "./src/js/entrypoints",
    // `pnpm zip` (Firefox) writes .output/streamdl-<version>-firefox.zip and .output/streamdl-<version>-sources.zip
    // (the source upload for AMO review; see BUILD.md). Dotfiles, node_modules and .output are excluded by WXT.
    zip: {
        excludeSources: ["store/screenshots/**", "stats.html", "stats-*.json"]
    },
    modules: ["wxt-module-console-forward"],
    webExt: {
        binaries: {
            firefox: browser
        },
        // firefoxArgs: ["-jsconsole"],
        firefoxProfile: profilePath,
        keepProfileChanges: true
    },
    manifest: ({ browser }) => ({
        name: "Libre StreamDL",
        description: "Download videos and streams (HLS, DASH, files) from web pages. No DRM circumvention, no tracking.",
        // popup and options strings: public/_locales (en, de)
        default_locale: "en",
        version: pkg.version,
        author: AUTHOR,
        developer: {
            name: AUTHOR,
            url: HOMEPAGE
        },
        homepage_url: HOMEPAGE,
        icons: {
            "16": "icons/icon-16.png",
            "32": "icons/icon-32.png",
            "48": "icons/icon-48.png",
            "96": "icons/icon-96.png",
            "128": "icons/icon-128.png"
        },
        browser_action: {
            // Firefox scales the SVG for the toolbar; Chromium needs raster icons
            default_icon: browser === "firefox" ? { "16": "icons/icon.svg", "32": "icons/icon.svg" }
                : { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png" },
            default_title: "Libre StreamDL"
        },
        // Every permission is explained in PERMISSIONS.md.
        permissions: [
            "webRequest",
            "downloads",
            "storage",
            // Chromium: the engine runs in an offscreen document, and Referer/Origin for our own requests are set
            // with declarativeNetRequest
            ...(browser === "firefox" ? [] : ["offscreen", "declarativeNetRequest", "declarativeNetRequestWithHostAccess"])
        ],
        host_permissions: ["<all_urls>"],
        browser_specific_settings: {
            gecko: {
                id: GECKO_ID,
                // data_collection_permissions needs 140 (desktop); OPFS sync access handles in workers need 111
                strict_min_version: "140.0",
                data_collection_permissions: {
                    "required": ["none"]
                }
            },
            // Firefox for Android: data_collection_permissions needs 142 there. Android is not tested (see README).
            gecko_android: {
                strict_min_version: "142.0"
            }
        }
    }),
    vite: () => ({
        // Not minified, so AMO reviewers can read the shipped code next to the sources
        build: { minify: false },
        plugins: [
            nodePolyfills(),
            {
                // Unminified output keeps "//#region <module id>" comments; WXT's virtual entrypoint ids contain the
                // absolute project path. Make them relative so the build does not depend on (or reveal) where it was
                // made and stays byte-identical across checkouts (BUILD.md, reproducible build).
                name: 'relative-region-paths',
                apply: 'build',
                renderChunk(code: string) {
                    const root = path.resolve('.') + '/';
                    return code.includes(root) ? { code: code.split(root).join(''), map: null } : null;
                }
            },
            {
                name: 'log-to-file',
                configureServer(server) {
                    const logFile = path.resolve('.wxt/wxt.log');

                    // Fresh file on every dev server start
                    fs.writeFileSync(logFile, '');

                    server.middlewares.use('/api/debug/client-logs', (req, res) => {
                        let body = '';
                        req.on('data', chunk => (body += chunk));
                        req.on('end', () => {
                            try {
                                const logs = JSON.parse(body);
                                for (const entry of logs.logs) {
                                    let line: string = entry.message;
                                    if (entry.extra.length > 0)
                                        line += '\n' + JSON.stringify(entry.extra, null, 2);
                                    fs.appendFileSync(logFile, line + '\n');
                                }
                            } catch { }
                            res.end('ok');
                        });
                    });
                },
            }
        ],
    }),
});

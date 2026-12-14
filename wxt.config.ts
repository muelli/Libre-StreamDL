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
// Only test builds (build-chrome.sh, tests/test_firefox.py) set STREAMDL_TEST=1 and get the control API.
const TEST_BUILD = process.env.STREAMDL_TEST === "1";

// The add-on id cannot change after the first upload to AMO.
// `pnpm release-check` fails while the id is a placeholder.
const GECKO_ID = "libre-streamdl@muelli.github.io";
const HOMEPAGE = "https://github.com/muelli/Libre-StreamDL";
const AUTHOR = "Tobias Mueller";
// `wxt build -b firefox --mv3`: the Firefox MV3 build (event page). Its zip must not replace the MV2 zip.
const FIREFOX_MV3 = browser === "firefox" && process.argv.includes("--mv3");
const profilePath = ".wxt/profile";

if (!fs.existsSync(profilePath)) {
    fs.mkdirSync(profilePath, { recursive: true });
}

// See https://wxt.dev/api/config.html
export default defineConfig({
    entrypointsDir: "./src/js/entrypoints",
    // The Firefox test build has its own folder. It must not replace a release build.
    ...(process.env.STREAMDL_OUTDIR ? { outDir: process.env.STREAMDL_OUTDIR } : {}),
    // `pnpm zip` writes the Firefox zip and the sources zip for the AMO review (see BUILD.md).
    // WXT excludes dotfiles, node_modules and .output.
    zip: {
        ...(FIREFOX_MV3 ? { artifactTemplate: "{{name}}-{{version}}-{{browser}}-mv3.zip" } : {}),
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
    manifest: ({ browser, manifestVersion }) => ({
        name: "Libre StreamDL",
        description: "Download videos and streams (HLS, DASH, files) from web pages. No DRM circumvention, no tracking.",
        // The popup and options strings are in public/_locales (en, de).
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
        // MV2 names the toolbar button browser_action, MV3 (Chromium, Firefox) names it action.
        [manifestVersion === 3 ? "action" : "browser_action"]: {
            // Firefox scales the SVG for the toolbar. Chromium needs raster icons.
            default_icon: browser === "firefox" ? { "16": "icons/icon.svg", "32": "icons/icon.svg" }
                : { "16": "icons/icon-16.png", "32": "icons/icon-32.png", "48": "icons/icon-48.png" },
            default_title: "Libre StreamDL"
        },
        // PERMISSIONS.md gives the reason for each permission.
        permissions: [
            "webRequest",
            "downloads",
            "storage",
            "contextMenus",
            // Chromium: the engine runs in an offscreen document. declarativeNetRequest sets Referer and Origin on our requests.
            ...(browser === "firefox" ? [] : ["offscreen", "declarativeNetRequest", "declarativeNetRequestWithHostAccess"]),
            // Firefox MV3 (event page): an alarm wakes the page again if it stopped while a download ran.
            ...(browser === "firefox" && manifestVersion === 3 ? ["alarms"] : [])
        ],
        host_permissions: ["<all_urls>"],
        // Alt+Shift keys: the browsers use few of them (README). Chromium accepts at most 4 suggested keys.
        commands: {
            [manifestVersion === 3 ? "_execute_action" : "_execute_browser_action"]: {
                suggested_key: { default: "Alt+Shift+S" }
            },
            "open-list": { suggested_key: { default: "Alt+Shift+L" }, description: "__MSG_cmdOpenList__" },
            "download-first": { suggested_key: { default: "Alt+Shift+D" }, description: "__MSG_cmdDownloadFirst__" },
            "download-all": { suggested_key: { default: "Alt+Shift+P" }, description: "__MSG_cmdDownloadAll__" }
        },
        browser_specific_settings: {
            gecko: {
                id: GECKO_ID,
                // data_collection_permissions needs 140 (desktop). OPFS sync access handles in workers need 111.
                strict_min_version: "140.0",
                data_collection_permissions: {
                    "required": ["none"]
                }
            },
            // Firefox for Android needs 142 for data_collection_permissions. Android status: docs/ANDROID.md.
            gecko_android: {
                strict_min_version: "142.0"
            }
        }
    }),
    vite: () => ({
        // No minification, so that AMO reviewers can compare the shipped code with the sources.
        build: { minify: false },
        define: { __STREAMDL_TEST__: JSON.stringify(TEST_BUILD) },
        plugins: [
            nodePolyfills(),
            {
                // Unminified output keeps "//#region <module id>" comments with absolute paths.
                // Relative paths make the build reproducible and do not show the build location (BUILD.md).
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

                    // Empty the log file at each dev server start.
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

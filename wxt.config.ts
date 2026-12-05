/**
 * Copyright (C) 2026 cognizance
 *
 * This file is part of StreamDL.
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
 */

import fs from "fs"
import { defineConfig } from 'wxt';
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import path from "path";
import pkg from './package.json';

const browser = process.env.WXT_BROWSER || "firefox";
const profilePath = ".wxt/profile";

if (!fs.existsSync(profilePath)) {
    fs.mkdirSync(profilePath, { recursive: true });
}

// See https://wxt.dev/api/config.html
export default defineConfig({
    entrypointsDir: "./src/js/entrypoints",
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
        description: "A full fledged downloader for videos and streams alike.",
        name: "StreamDL",
        // popup and options strings: public/_locales (en, de)
        default_locale: "en",
        version: pkg.version,
        author: "Antiquete",
        developer: {
            name: "Antiquete"
        },
        homepage_url: "https://gitlab.com/Antiquete/steamdl",
        icons: {
            "48": "icons/icon.svg",
            "96": "icons/icon.svg"
        },
        browser_action: {
            default_icon: {
                "48": "icons/icon.svg",
                "96": "icons/icon.svg"
            },
            default_title: "StreamDL",
            browser_style: true
        },
        permissions: [
            "webRequest",
            "tabs",
            "downloads",
            "storage",
            // Chromium: the engine runs in an offscreen document, and Referer/Origin for our own requests are set
            // with declarativeNetRequest
            ...(browser === "firefox" ? [] : ["offscreen", "declarativeNetRequest", "declarativeNetRequestWithHostAccess"])
        ],
        host_permissions: ["<all_urls>"],
        browser_specific_settings: {
            gecko: {
                data_collection_permissions: {
                    "required": ["none"]
                }
            }
        }
    }),
    vite: () => ({
        plugins: [
            nodePolyfills(),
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

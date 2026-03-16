/**
 * Copyright (C) 2026 Hari Saksena <antiquete@proton.me>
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

export default defineContentScript({
    matches: ["<all_urls>"],
    main(ctx) {
        const match = document.documentElement.innerHTML.match(/#EXTM3U[\s\S]*?#EXT-X-ENDLIST/);

        if (match) {
            browser.runtime.sendMessage({ type: "content-m3u8", data: match[0] });
        }
    }
})
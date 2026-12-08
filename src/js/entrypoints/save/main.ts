/**
 * Copyright (C) 2026 Tobias Mueller
 *
 * This file is part of StreamDL.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * StreamDL is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * StreamDL is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with StreamDL.  If not, see <https://www.gnu.org/licenses/>.
 */

// Save page: the background opens it when the browser has no downloads API.
// A tap on the link is a user action, so the browser saves the file.
// The background keeps the file until this tab closes.

import "../popup/style.css";
import "./style.css";
import { applyTheme, localize } from "../../i18n";

const $ = (id: string) => document.getElementById(id)!;

async function main() {
  localize();
  try {
    applyTheme(String((await browser.storage.local.get("theme")).theme ?? ""));
  } catch { }
  const token = new URLSearchParams(location.search).get("s") ?? "";
  const port = browser.runtime.connect({ name: "save:" + token });
  port.onMessage.addListener((m: any) => {
    if (m?.type !== "file" || !/^blob:/.test(String(m.url))) {
      $("saveGone").hidden = false;
      $("saveHint").hidden = true;
      return;
    }
    const link = $("saveLink") as HTMLAnchorElement;
    link.href = m.url;
    link.download = String(m.filename);
    $("saveName").textContent = String(m.filename);
    document.title = String(m.filename);
    link.hidden = false;
    link.addEventListener("click", () => {
      port.postMessage({ type: "clicked" });
      $("saveDone").hidden = false;
    });
  });
}

void main();

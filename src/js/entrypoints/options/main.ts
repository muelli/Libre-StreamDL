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

// Each change is stored at once. The engine reads the settings when it needs them.
// Thus no reload is necessary.

import "../popup/style.css";
import "./style.css";
import { DEFAULTS, loadSettings, normalize, type Settings } from "../../settings";
import { fileNameFrom } from "../../filename";
import { applyTheme, localize, t } from "../../i18n";

const form = document.querySelector<HTMLFormElement>("#settings")!;
const field = <T extends HTMLElement = HTMLInputElement>(name: string) => form.querySelector<T>(`[name="${name}"]`)!;

function show(s: Settings) {
  field("subfolder").value = s.subfolder;
  field("saveAs").checked = s.saveAs;
  field("filenameTemplate").value = s.filenameTemplate;
  field("maxDownloads").value = String(s.maxDownloads);
  field("threads").value = String(s.threads);
  field("minFileSizeKiB").value = String(Math.round(s.minFileSize / 1024));
  field("links").checked = s.links;
  field("keepHistory").checked = s.keepHistory;
  field("liveFromStart").checked = s.liveFromStart;
  field<HTMLSelectElement>("theme").value = s.theme;
  field<HTMLSelectElement>("outputFormat").value = s.outputFormat;
  example(s);
  applyTheme(s.theme);
}

function example(s: Settings) {
  const name = fileNameFrom(s.filenameTemplate, "index." + s.outputFormat, "Lecture 3: Signals", "https://video.example.org/watch/3");
  document.querySelector("#example")!.textContent = (s.subfolder ? s.subfolder + "/" : "") + name;
}

function read(): Settings {
  return normalize({
    subfolder: field("subfolder").value,
    saveAs: field("saveAs").checked,
    filenameTemplate: field("filenameTemplate").value,
    maxDownloads: field("maxDownloads").value,
    threads: field("threads").value,
    minFileSize: Number(field("minFileSizeKiB").value) * 1024,
    links: field("links").checked,
    keepHistory: field("keepHistory").checked,
    liveFromStart: field("liveFromStart").checked,
    theme: field<HTMLSelectElement>("theme").value,
    outputFormat: field<HTMLSelectElement>("outputFormat").value
  });
}

let statusTimer: ReturnType<typeof setTimeout> | undefined;
async function save() {
  const s = read();
  await browser.storage.local.set({ ...s });
  example(s);
  applyTheme(s.theme);
  const status = document.querySelector("#status")!;
  status.textContent = t("optSaved");
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { status.textContent = ""; }, 1500);
}

async function main() {
  localize();
  show(await loadSettings());
  form.addEventListener("change", () => void save());
  form.addEventListener("input", ev => { if ((ev.target as HTMLElement).id === "filenameTemplate" || (ev.target as HTMLElement).id === "subfolder") example(read()); });
  form.addEventListener("submit", ev => { ev.preventDefault(); void save(); });
  document.querySelector("#reset")!.addEventListener("click", async () => {
    show({ ...DEFAULTS });
    await save();
  });
}

void main();

/**
 * Copyright (C) 2020 Hari Saksena <antiquete@proton.me>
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
 * along with StreamDL.  If not, see <http://www.gnu.org/licenses/>.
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

// The popup: what was found in this tab (or in all tabs, or what is downloading), with quality/audio/subtitle
// choice, file name, progress, errors, and the commands. State lives in the engine; this page only draws the entries
// it is sent (port "popup": a "list" first, then entryAdded/entryUpdated/entryRemoved/progressChanged) and sends commands.
// All page-derived text (names, URLs, track names) goes in with textContent, never as HTML.

import "@fortawesome/fontawesome-free/css/all.css";
import "./style.css";

import { FileTypes } from "../../FileTypes";
import { DownloadStates } from "../../DownloadStates";
import { applyTheme, localize, t } from "../../i18n";

type View = "tab" | "all" | "downloads";
interface Entry {
  id: number; type: string; url: string; fileName: string; state: DownloadStates; tabId: number;
  progress: any; drm: boolean; protected: boolean; live: boolean; startable: boolean; fetched: boolean;
  error: string; downloadId?: number; size: number | null; sizeExact: boolean; duration: number | null;
  qualities: { video: string[], audio: string[], subtitles: string[] };
  selected: { video: number, audio: number, subtitle: number };
}

const S = DownloadStates;
const ACTIVE = new Set([S.INITIALIZING, S.STARTED, S.PAUSED, S.QUEUED]);
const entries = new Map<number, Entry>();
const panel = document.querySelector<HTMLElement>("#dl-entries")!;
const template = document.querySelector<HTMLTemplateElement>("#entry-template")!;
let view: View = "tab";
let viewPicked = false;
let activeTabId: number | undefined;
let port: Browser.runtime.Port;

// ---- formatting --------------------------------------------------------------------------------------------------

function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n) || n < 0)
    return "?";
  const units = ["B", "kB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return (i === 0 ? String(Math.round(n)) : n.toFixed(n < 10 ? 1 : 0)) + " " + units[i];
}

function clock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0)
    return "";
  const s = Math.round(seconds), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : String(m)) + ":" + String(r).padStart(2, "0");
}

function host(url: string): string {
  try { return new URL(url).hostname; } catch { return ""; }
}

function kindOf(e: Entry): { icon: string, label: string, category: string } {
  switch (e.type as any) {
    case FileTypes.VIDEO_M3U8_REMOTE: case FileTypes.VIDEO_M3U8_INLINE: return { icon: "fa-tower-broadcast", label: "HLS", category: "stream" };
    case FileTypes.VIDEO_DASH_XML: case FileTypes.VIDEO_DASH_JSON: return { icon: "fa-satellite-dish", label: "DASH", category: "stream" };
    case FileTypes.VIDEO_FILE: return { icon: "fa-film", label: t("kindVideo"), category: "file" };
    case FileTypes.AUDIO_FILE: return { icon: "fa-headphones", label: t("kindAudio"), category: "file" };
    case FileTypes.SUB_VTT: case FileTypes.SUB_SRT: case FileTypes.SUB_TTML: return { icon: "fa-closed-captioning", label: t("kindSubtitles"), category: "subtitle" };
    default: return { icon: "fa-file", label: "", category: "other" };
  }
}

function fillSelect(select: HTMLSelectElement, options: [number, string][], selected: number) {
  const key = JSON.stringify(options);
  if (select.dataset.options !== key) {
    select.replaceChildren(...options.map(([v, label]) => {
      const o = document.createElement("option");
      o.value = String(v);
      o.textContent = label;
      return o;
    }));
    select.dataset.options = key;
  }
  select.value = String(selected);
}

// ---- drawing -----------------------------------------------------------------------------------------------------

function element(id: number): HTMLElement | null {
  return panel.querySelector<HTMLElement>(`.entry[data-id="${id}"]`);
}

function upsert(e: Entry) {
  entries.set(e.id, e);
  let el = element(e.id);
  if (!el) {
    el = (template.content.firstElementChild!.cloneNode(true)) as HTMLElement;
    el.dataset.id = String(e.id);
    el.id = "dl-" + e.id;
    localize(el);
    wire(el);
    // newest first
    const after = [...panel.querySelectorAll<HTMLElement>(".entry")].find(x => Number(x.dataset.id) < e.id);
    panel.insertBefore(el, after ?? null);
  }
  draw(el, e);
  refreshView();
}

function draw(el: HTMLElement, e: Entry) {
  const kind = kindOf(e);
  el.dataset.tab = String(e.tabId);
  el.dataset.state = S[e.state];
  el.dataset.category = kind.category;
  el.querySelector(".type")!.className = "type fas " + kind.icon;
  const name = el.querySelector<HTMLElement>(".name")!;
  name.textContent = e.fileName;
  name.title = e.fileName;

  // tags: DRM, LIVE, state
  const tags: [string, string, string][] = [];
  if (e.drm)
    tags.push(["tag-drm", "DRM", t(e.protected ? "drmProtectedHint" : "drmPageHint")]);
  if (e.live)
    tags.push(["tag-live", "LIVE", t("liveHint")]);
  const stateTag: Partial<Record<DownloadStates, [string, string]>> = {
    [S.QUEUED]: ["tag-queued", t("stateQueued")], [S.PAUSED]: ["tag-paused", t("statePaused")],
    [S.COMPLETED]: ["tag-done", t("stateCompleted")], [S.STOPPED]: ["tag-stopped", t("stateStopped")],
    [S.FAILED]: ["tag-failed", t("stateFailed")], [S.FETCHING]: ["tag-fetching", t("stateFetching")]
  };
  const st = stateTag[e.state];
  if (st)
    tags.push([st[0], st[1], ""]);
  el.querySelector(".tags")!.replaceChildren(...tags.map(([cls, text, title]) => {
    const s = document.createElement("span");
    s.className = "tag " + cls;
    s.textContent = text;
    if (title)
      s.title = title;
    return s;
  }));

  // meta: host · kind · size · duration
  const size = e.size !== null ? (e.sizeExact ? "" : "~") + bytes(e.size) : "";
  el.querySelector(".meta")!.textContent = [host(e.url), kind.label, size, clock(e.duration)].filter(Boolean).join(" · ");
  el.querySelector<HTMLElement>(".meta")!.title = e.url;

  // pickers
  const busy = ACTIVE.has(e.state) || e.state === S.FETCHING;
  const v = el.querySelector<HTMLSelectElement>(".q-video")!;
  const a = el.querySelector<HTMLSelectElement>(".q-audio")!;
  const sub = el.querySelector<HTMLSelectElement>(".q-subs")!;
  const video = e.qualities.video ?? [];
  const audio = e.qualities.audio ?? [];
  const subs = e.qualities.subtitles ?? [];
  fillSelect(v, video.map((q, i) => [i, q]), e.selected.video);
  fillSelect(a, audio.map((q, i) => [i, q === "None" ? t("noAudio") : q]), e.selected.audio);
  fillSelect(sub, [[-1, t("noSubtitles")], ...subs.map((q, i) => [i, t("subtitlesNamed", q)] as [number, string])], e.selected.subtitle ?? -1);
  v.hidden = video.length <= 1;
  a.hidden = audio.length <= 1 || audio.every(x => x === "Auto");
  sub.hidden = subs.length === 0;
  for (const s of [v, a, sub])
    s.disabled = busy;
  el.querySelector<HTMLElement>(".pickers")!.hidden = v.hidden && a.hidden && sub.hidden;

  // error
  const err = el.querySelector<HTMLElement>(".error")!;
  err.hidden = !(e.state === S.FAILED && e.error);
  err.textContent = e.state === S.FAILED ? e.error : "";

  // buttons
  const show = (action: string, on: boolean) => { el.querySelector<HTMLElement>(`[data-action="${action}"]`)!.hidden = !on; };
  const finished = [S.COMPLETED, S.STOPPED].includes(e.state);
  const saving = e.progress?.phase === "mux" || e.progress?.phase === "save";
  show("start", e.startable && [S.IDLE, S.FETCHING, S.COMPLETED, S.STOPPED].includes(e.state));
  show("resume", e.state === S.PAUSED);
  show("pause", (e.state === S.STARTED || e.state === S.INITIALIZING) && !saving);
  show("stop", e.live && [S.STARTED, S.PAUSED].includes(e.state) && !saving);
  show("cancel", ACTIVE.has(e.state));
  show("retry", e.state === S.FAILED && e.startable && !e.protected);
  show("show", finished && e.downloadId !== undefined && e.downloadId !== null);
  show("rename", !saving && !finished);
  const start = el.querySelector<HTMLButtonElement>('[data-action="start"]')!;
  start.disabled = e.state === S.FETCHING || e.protected;
  start.classList.toggle("primary", !finished);
  start.querySelector("span")!.textContent = e.protected ? t("protected") : finished ? t("downloadAgain") : t("download");
  start.title = e.protected ? t("drmProtectedHint") : "";

  drawProgress(el, e);
}

function drawProgress(el: HTMLElement, e: Entry) {
  const p = e.progress ?? {};
  const area = el.querySelector<HTMLElement>(".progress-area")!;
  const bar = el.querySelector<HTMLProgressElement>("progress")!;
  const text = el.querySelector<HTMLElement>(".progress-text")!;
  area.hidden = !ACTIVE.has(e.state);
  if (area.hidden)
    return;
  const size = Number.isFinite(p.size) && p.size > 0 ? p.size : null;
  const done = bytes(p.doneBytes ?? 0);
  const of = size !== null ? t("ofSize", (p.sizeExact ? "" : "~") + bytes(size)) : "";
  let line: string;
  let value: number | null = Number.isFinite(p.percent) ? p.percent : null;
  if (e.state === S.QUEUED) {
    line = t("queuedHint");
    value = 0;
  } else if (p.phase === "mux") {
    value = Number.isFinite(p.muxPercent) ? p.muxPercent : null;
    line = t("writingMp4") + (value !== null ? " " + Math.round(value * 100) + "%" : "");
  } else if (p.phase === "save") {
    line = t("savingFile");
    value = null;
  } else if (e.state === S.PAUSED) {
    line = [t("statePaused"), done + (of ? " " + of : "")].join(" · ");
  } else if (e.live && Number.isFinite(p.doneSeconds)) {
    line = [t("recorded", clock(p.doneSeconds)), done, p.speed > 0 ? bytes(p.speed) + "/s" : ""].filter(Boolean).join(" · ");
    value = null;
  } else {
    const pct = value !== null ? Math.floor(value * 100) + "%" : "";
    line = [pct, done + (of ? " " + of : ""), p.speed > 0 ? bytes(p.speed) + "/s" : "", Number.isFinite(p.eta) && p.eta !== null && p.speed > 0 ? t("timeLeft", clock(p.eta)) : ""]
      .filter(Boolean).join(" · ");
  }
  if (value === null)
    bar.removeAttribute("value");   // indeterminate
  else
    bar.value = Math.max(0, Math.min(1, value));
  text.textContent = line;
}

function visible(e: Entry): boolean {
  if (view === "tab")
    return e.tabId === activeTabId;
  if (view === "downloads")
    return e.state !== S.IDLE && e.state !== S.FETCHING;
  return true;
}

function refreshView() {
  const counts: Record<View, number> = { tab: 0, all: 0, downloads: 0 };
  for (const e of entries.values()) {
    counts.all++;
    if (e.tabId === activeTabId) counts.tab++;
    if (e.state !== S.IDLE && e.state !== S.FETCHING) counts.downloads++;
  }
  for (const b of document.querySelectorAll<HTMLElement>(".views [role=tab]")) {
    const v = b.dataset.view as View;
    b.setAttribute("aria-selected", String(v === view));
    b.tabIndex = v === view ? 0 : -1;
    b.querySelector(".count")!.textContent = counts[v] ? String(counts[v]) : "";
  }
  panel.setAttribute("aria-labelledby", "view-" + view);
  let shown = 0, idle = 0;
  for (const el of panel.querySelectorAll<HTMLElement>(".entry")) {
    const e = entries.get(Number(el.dataset.id));
    const on = !!e && visible(e);
    el.hidden = !on;
    if (on) {
      shown++;
      if (e!.state === S.IDLE && e!.startable && !e!.protected) idle++;
    }
  }
  const empty = document.querySelector<HTMLElement>("#empty")!;
  empty.hidden = shown > 0;
  empty.textContent = view === "tab" ? t("emptyTab") : view === "downloads" ? t("emptyDownloads") : t("emptyAll");
  document.querySelector<HTMLElement>("#downloadAll")!.hidden = idle < 2;
}

function setView(v: View, picked = true) {
  view = v;
  viewPicked ||= picked;
  refreshView();
}

/** On opening: this tab when it has items; else everything (unless the user picked a view already). */
function defaultView() {
  if (viewPicked)
    return;
  const inTab = [...entries.values()].some(e => e.tabId === activeTabId);
  setView(inTab || entries.size === 0 ? "tab" : "all", false);
}

// ---- commands ------------------------------------------------------------------------------------------------------

function send(type: string, data: any = {}) {
  port.postMessage({ type, data });
}

function notify(text: string) {
  const el = document.querySelector<HTMLElement>("#notify")!;
  el.textContent = text;
  el.classList.add("show");
  clearTimeout((notify as any).timer);
  (notify as any).timer = setTimeout(() => el.classList.remove("show"), 2000);
}

function wire(el: HTMLElement) {
  const id = () => Number(el.dataset.id);
  const entry = () => entries.get(id())!;
  el.querySelector(".actions")!.addEventListener("click", async ev => {
    const button = (ev.target as HTMLElement).closest<HTMLElement>("[data-action]");
    if (!button)
      return;
    const e = entry();
    switch (button.dataset.action) {
      case "start": case "retry": case "resume": send("start", { downloadId: e.id }); break;
      case "pause": send("pause", { downloadId: e.id }); break;
      case "stop": send("stop", { downloadId: e.id }); break;
      case "cancel": send("cancel", { downloadId: e.id }); break;
      case "remove": send("remove", { downloadId: e.id }); removeEntry(e.id); break;
      case "rename": startRename(el); break;
      case "copy":
        try {
          await navigator.clipboard.writeText(e.url);
          notify(t("urlCopied"));
        } catch {
          notify(t("copyFailed"));
        }
        break;
      case "open": await browser.tabs.create({ url: e.url }); break;
      case "show":
        if (e.downloadId !== undefined)
          Promise.resolve(browser.downloads.show(e.downloadId) as unknown).catch(() => notify(t("fileGone")));
        break;
    }
  });
  const onSelect = () => send("qualitySelect", {
    downloadId: id(),
    videoTrack: el.querySelector<HTMLSelectElement>(".q-video")!.value,
    audioTrack: el.querySelector<HTMLSelectElement>(".q-audio")!.value,
    subtitle: el.querySelector<HTMLSelectElement>(".q-subs")!.value
  });
  for (const s of el.querySelectorAll("select"))
    s.addEventListener("change", onSelect);
  el.querySelector(".name")!.addEventListener("dblclick", () => startRename(el));
  const form = el.querySelector<HTMLFormElement>(".rename")!;
  form.addEventListener("submit", ev => {
    ev.preventDefault();
    const value = form.querySelector<HTMLInputElement>(".name-input")!.value.trim();
    if (value)
      send("rename", { downloadId: id(), fileName: value + (form.dataset.ext ?? "") });
    endRename(el);
  });
  form.querySelector(".rename-cancel")!.addEventListener("click", () => endRename(el));
  form.addEventListener("keydown", ev => { if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); endRename(el); } });
}

/** Edit the name without its extension (the extension stays what the output format is). */
function startRename(el: HTMLElement) {
  const e = entries.get(Number(el.dataset.id));
  if (!e)
    return;
  const form = el.querySelector<HTMLFormElement>(".rename")!;
  const input = form.querySelector<HTMLInputElement>(".name-input")!;
  const ext = e.fileName.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? "";
  form.dataset.ext = ext;
  input.value = ext ? e.fileName.slice(0, -ext.length) : e.fileName;
  form.hidden = false;
  el.querySelector<HTMLElement>(".name")!.hidden = true;
  input.focus();
  input.select();
}

function endRename(el: HTMLElement) {
  el.querySelector<HTMLFormElement>(".rename")!.hidden = true;
  el.querySelector<HTMLElement>(".name")!.hidden = false;
  el.querySelector<HTMLElement>('[data-action="rename"]')?.focus();
}

function removeEntry(id: number) {
  entries.delete(id);
  element(id)?.remove();
  refreshView();
}

// ---- signals from the background -------------------------------------------------------------------------------------

function onSignal(signal: any) {
  const d = signal.data;
  switch (signal.type) {
    case "list":
      for (const e of d as Entry[])
        upsert(e);
      for (const id of [...entries.keys()])
        if (!(d as Entry[]).some(e => e.id === id))
          removeEntry(id);
      defaultView();
      break;
    case "entryAdded":
      upsert(d.entry);
      break;
    case "entryUpdated":
      if (entries.has(d.downloadId))
        upsert(d.entry);
      break;
    case "entryRemoved":
      removeEntry(d.downloadId);
      break;
    case "progressChanged": {
      const e = entries.get(d.downloadId);
      const el = element(d.downloadId);
      if (e && el) {
        e.progress = d.progress;
        drawProgress(el, e);
        // the phase decides which buttons make sense (no pause while writing the MP4)
        if ((el.dataset.phase ?? "") !== (d.progress.phase ?? "")) {
          el.dataset.phase = d.progress.phase ?? "";
          draw(el, e);
        }
      }
      break;
    }
  }
}

// ---- start -----------------------------------------------------------------------------------------------------------

async function main() {
  localize();
  try {
    applyTheme(String((await browser.storage.local.get("theme")).theme ?? ""));
  } catch { }

  // ?tab=<id> shows that tab's items (tests open the popup as a page, where the active tab is the page itself)
  const param = Number(new URLSearchParams(location.search).get("tab"));
  if (Number.isInteger(param) && param > 0)
    activeTabId = param;
  else
    activeTabId = (await browser.tabs.query({ currentWindow: true, active: true }))[0]?.id;

  const tabs = [...document.querySelectorAll<HTMLElement>(".views [role=tab]")];
  for (const b of tabs) {
    b.addEventListener("click", () => setView(b.dataset.view as View));
    b.addEventListener("keydown", ev => {
      const i = tabs.indexOf(b);
      const next = ev.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : ev.key === "ArrowLeft" ? tabs[(i + tabs.length - 1) % tabs.length] : null;
      if (next) {
        ev.preventDefault();
        next.focus();
        setView(next.dataset.view as View);
      }
    });
  }
  document.querySelector("#clearButton")!.addEventListener("click", () => {
    // what is shown and not running: found-only, finished and failed items
    for (const e of [...entries.values()])
      if (visible(e) && !ACTIVE.has(e.state)) {
        send("remove", { downloadId: e.id });
        removeEntry(e.id);
      }
  });
  document.querySelector("#downloadAll")!.addEventListener("click", () => {
    for (const e of [...entries.values()].sort((x, y) => x.id - y.id))
      if (visible(e) && e.state === S.IDLE && e.startable && !e.protected)
        send("start", { downloadId: e.id });
  });
  document.querySelector("#optionsButton")!.addEventListener("click", () => browser.runtime.openOptionsPage());

  port = browser.runtime.connect({ name: "popup" });
  port.onMessage.addListener(onSignal);
  refreshView();
}

void main();

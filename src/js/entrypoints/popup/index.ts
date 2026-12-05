/**
 * Copyright (C) 2020 Hari Saksena <antiquete@proton.me>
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
 * along with StreamDL.  If not, see <http://www.gnu.org/licenses/>.
 *
 * @format
 */

// Fontawesome
import "@fortawesome/fontawesome-free/css/all.css";

// Style
import "./style.sass";

// Template
import T from "../../../templates/entry.html?raw";

import prettyBytes from "pretty-bytes";
import prettyMiliseconds from "pretty-ms";

import { FileTypes } from "../../FileTypes";
import { DownloadStates } from "../../DownloadStates";
import { Log, LogType, sizeToString } from "../../common";

// Global variables
var panel = document.querySelector("#dl-entries");

const Category = Object.freeze({
  STREAM: "streams",
  SUBTITLE: "subtitles",
  VIDEO: "videos",
});

const Filter = Object.freeze({
  ACTIVE: "active",
  IDLE: "idle",
  COMPLETED: "completed",
  EMPTY: "empty"
});

// HTMLElement prototype hooks
declare global {
  interface HTMLElement {
    setCategory(category: any): HTMLElement;
    setFilter(filter: any): void;
    isTabActive(): Promise<boolean>;
    isCategorySet(): Promise<boolean>;
    isFilterSet(): boolean;
    updateVisiblity(): void;
    entry(): HTMLElement;
  }
}

HTMLElement.prototype.setCategory = function (category) {
  this.dataset.category = category;
  return this;
};
HTMLElement.prototype.setFilter = function (filter) {
  this.dataset.filter = filter;
};
HTMLElement.prototype.isTabActive = async function () {
  let tab = await browser.tabs.query({ currentWindow: true, active: true });
  return this.dataset.tab == tab[0].id;
}
HTMLElement.prototype.isCategorySet = async function () {
  if (document.querySelector("#category-all")?.className.includes("is-active"))
    return true;

  if (document.querySelector("#category-activeTab")?.className.includes("is-active") && (await this.isTabActive()))
    return true;

  if (document.querySelector(`#category-${this.dataset.category}`)?.className.includes("is-active"))
    return true;

  return false;
};
HTMLElement.prototype.isFilterSet = function () {
  return (document.querySelector(`#filter-${this.dataset.filter}`) as HTMLInputElement | null)?.checked ?? false;
};
HTMLElement.prototype.updateVisiblity = async function () {
  if ((await this.isCategorySet()) && this.isFilterSet())
    this.style.display = "block";
  else
    this.style.display = "none";
};
HTMLElement.prototype.entry = function () {
  return this.closest(".entry")!;
};

// Functions
function findContainer(id: string) {
  return document.querySelector<HTMLElement>(`#dl-${id}`);
}

function addEntry(entryVars: any) {
  // Set icon
  let category = "";
  let icon = "";
  let startable = true;
  switch (entryVars.type) {
    case FileTypes.VIDEO_M3U8_REMOTE:
      category = Category.STREAM;
      icon = "broadcast-tower";
      break;
    case FileTypes.SUB_VTT:
    case FileTypes.SUB_SRT:
    case FileTypes.SUB_TTML:
      category = Category.SUBTITLE;
      icon = "closed-captioning";
      break;
    case FileTypes.VIDEO_FILE:
      category = Category.VIDEO;
      icon = "film";
      break;
    case FileTypes.AUDIO_FILE:
      category = Category.VIDEO;
      icon = "headphones";
      break;
    case FileTypes.VIDEO_DASH_JSON:
      category = Category.STREAM;
      icon = "satellite-dish";
      break;
    case FileTypes.ENC1_SOURCE:
    case FileTypes.ENC1_REF:
      startable = false;
      icon = "anchor-lock";
      break;
    default:
      icon = "file";
      break;
  }

  Log(LogType.TRACE, entryVars.id, "POPUP: Add entry row", entryVars);

  // Set to file size or segments number
  let totalSegmentsOrBytes = entryVars.progressMode == 0 ? entryVars.progress.totalBytes : entryVars.progress.segmentsStatus.length;

  // Create entry html
  let vars: any = {
    id: entryVars.id,
    containerId: `dl-${entryVars.id}`,
    icon: icon,
    name: entryVars.fileName,
    url: entryVars.url,
    progress: entryVars.progress.percent,
    percent: Math.round((!Number.isNaN(entryVars.progress.percent) ? entryVars.progress.percent : 0) * 100),
    total: startable ? (entryVars.fetched ? sizeToString(totalSegmentsOrBytes, entryVars.progressMode) : "Fetching...") : "ENCRYPTED",
    done: prettyBytes(entryVars.progress.doneBytes),
    speed: prettyBytes(!Number.isNaN(entryVars.progress.avgSpeed) ? entryVars.progress.avgSpeed : 0) + "/s",
    eta: (entryVars.progress.eta == Infinity || Number.isNaN(entryVars.progress.eta)) ? "∞" : prettyMiliseconds(Math.round(entryVars.progress.eta)),
  };
  let html = T;
  Object.keys(vars).forEach(v => { html = html.replaceAll("${" + v + "}", vars[v]); });

  // Create entry
  panel?.insertAdjacentHTML("afterbegin", html);

  // Find created entry
  let entry = document.getElementById(`dl-${entryVars.id}`)!;

  // Tracks
  updateVideoTracks(entryVars.id, entryVars.qualities.video, entryVars.selected.video);
  updateAudioTracks(entryVars.id, entryVars.qualities.audio, entryVars.selected.audio);
  updateSubtitleTracks(entryVars.id, entryVars.qualities.subtitles, entryVars.selected.subtitle);

  // Datasets
  entry.dataset.id = entryVars.id;
  entry.dataset.name = entryVars.fileName;
  entry.dataset.url = entryVars.url;
  entry.dataset.category = category;
  entry.dataset.filter = Filter.IDLE;
  entry.dataset.tab = entryVars.tabId;
  entry.dataset.size = totalSegmentsOrBytes;
  entry.dataset.progressMode = entryVars.progressMode;

  // Controls
  if (!startable)
    entry.querySelector("#startButton")?.remove();

  // Attach event handlers
  entry.querySelector("#startButton")?.addEventListener("click", startButtonAction);
  entry.querySelector("#restartButton")?.addEventListener("click", startButtonAction);
  entry.querySelector("#pauseButton")?.addEventListener("click", pauseButtonAction);
  entry.querySelector("#stopButton")?.addEventListener("click", stopButtonAction);
  entry.querySelector("#deleteButton")?.addEventListener("click", deleteButtonAction);
  entry.querySelector("#copyButton")?.addEventListener("click", copyButtonAction);
  entry.querySelector("#name")?.addEventListener("click", toggleNameEdit);
  entry.querySelector("#closeEdit")?.addEventListener("click", toggleNameEdit);
  entry.querySelector("#saveEdit")?.addEventListener("click", saveEditAction);
  entry.querySelector("#tracksVideo")?.addEventListener("change", trackSelect);
  entry.querySelector("#tracksAudio")?.addEventListener("change", trackSelect);
  entry.querySelector("#tracksSubs")?.addEventListener("change", trackSelect);

  if (entryVars.drm)
    markDrm(entryVars.id);
  updateState(entryVars.id, entryVars.state);
  updateSize(entryVars.id, totalSegmentsOrBytes, entryVars.progressMode);
  updateProgress(entryVars.id, entryVars.progress);
}

function startButtonAction(this: HTMLElement) {
  // Start download
  port.postMessage({
    type: "start",
    data: {
      downloadId: this.entry().dataset.id
    }
  })
}

function pauseButtonAction(this: HTMLElement) {
  // Pause download
  port.postMessage({
    type: "pause",
    data: {
      downloadId: this.entry().dataset.id,
    }
  })
}

function stopButtonAction(this: HTMLElement) {
  // Pause download
  port.postMessage({
    type: "stop",
    data: {
      downloadId: this.entry().dataset.id,
    }
  })
}

function deleteButtonAction(this: HTMLElement) {
  // Remove download
  port.postMessage({
    type: "remove",
    data: {
      downloadId: this.entry().dataset.id,
    }
  })
  this.entry().remove();
}

function copyButtonAction(this: HTMLElement) {
  navigator.clipboard.writeText(this.entry().dataset.url ?? "");

  let el = document.querySelector<HTMLElement>("#notify");
  if (el) {
    el.getAnimations().forEach(a => a.cancel()),
      el.style.display = "block",
      el.textContent = "· Copied",
      el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 2000, fill: "forwards" })
        .onfinish = () => el.style.display = "none";
  }
}

function toggleNameEdit(this: HTMLElement) {
  // Find entry
  let entry = this.entry();

  // Reset name to saved name
  entry.querySelector<HTMLInputElement>("#name-input")?.setAttribute("value", entry.dataset.name!);

  // Toggle name display and input
  entry.querySelectorAll(".name-edit").forEach(e => e.classList.toggle("is-hidden"));
}

function saveEditAction(this: HTMLElement) {
  let entry = this.entry();
  let id = entry.dataset.id;
  let fileName = entry.querySelector<HTMLInputElement>("#name-input")?.value ?? entry.dataset.name;
  entry.dataset.name = fileName;

  entry.querySelector("#closeEdit")?.dispatchEvent(new MouseEvent("click", {}));

  port.postMessage({
    type: "rename", data: {
      downloadId: id,
      fileName: fileName,
    }
  });

  changeName(id!, fileName!);
}

function changeName(id: string, fileName: string) {
  let entry = findContainer(id);
  if (entry) {
    entry.querySelector("#name")!.textContent = fileName;
    entry.querySelector<HTMLInputElement>("#name-input")?.setAttribute("value", fileName);
  }
}

function trackSelect(this: HTMLElement, event: Event) {
  let entry = this.entry();
  let id = entry.dataset.id;

  port.postMessage({
    type: "qualitySelect",
    data: {
      downloadId: id,
      videoTrack: (entry.querySelector("#tracksVideo") as HTMLSelectElement).value,
      audioTrack: (entry.querySelector("#tracksAudio") as HTMLSelectElement).value,
      subtitle: (entry.querySelector("#tracksSubs") as HTMLSelectElement | null)?.value
    }
  });
}

function updateState(id: string, state: DownloadStates) {
  let entry = findContainer(id);
  if (!entry)
    return;

  let progressBar = entry.querySelector("progress");

  entry.querySelectorAll(".ui-dynamic").forEach(e => e.classList.add("is-hidden"));

  switch (state) {
    case DownloadStates.FETCHING:
      entry.setFilter(Filter.IDLE);
      entry.querySelectorAll(".show-on-fetching").forEach(e => e.classList.remove("is-hidden"));
      break;
    case DownloadStates.IDLE:
      entry.setFilter(Number(entry.dataset.size) > 0 ? Filter.IDLE : Filter.EMPTY);
      entry.querySelectorAll(".show-on-idle").forEach(e => e.classList.remove("is-hidden"));
      progressBar?.setAttribute("value", "0");
      break;
    case DownloadStates.INITIALIZING:
      entry.setFilter(Filter.ACTIVE);
      entry.querySelectorAll(".show-on-initializing").forEach(e => e.classList.remove("is-hidden"));
      progressBar?.setAttribute("value", "0");
      break;
    case DownloadStates.STARTED:
      entry.setFilter(Filter.ACTIVE);
      entry.querySelectorAll(".show-on-started").forEach(e => e.classList.remove("is-hidden"));
      break;
    case DownloadStates.PAUSED:
      entry.setFilter(Filter.ACTIVE);
      entry.querySelectorAll(".show-on-paused").forEach(e => e.classList.remove("is-hidden"));
      break;
    case DownloadStates.FAILED:
      entry.setFilter(Filter.IDLE);
      entry.querySelectorAll(".show-on-failed").forEach(e => e.classList.remove("is-hidden"));
      progressBar?.setAttribute("value", "0");
      break;
    case DownloadStates.COMPLETED:
      entry.setFilter(Filter.COMPLETED);
      entry.querySelectorAll(".show-on-completed").forEach(e => e.classList.remove("is-hidden"));
      break;
    case DownloadStates.STOPPED:
      entry.setFilter(Filter.COMPLETED);
      console.log(entry);
      entry.querySelectorAll(".show-on-stopped").forEach(e => e.classList.remove("is-hidden"));
      break;
  }

  entry.updateVisiblity();
}

function updateProgress(id: string, progress: any) {
  // Select progress entry
  let entry = findContainer(id);
  if (!entry)
    return;

  // Progress Stats
  if (progress.percent > 0) {
    let timeRemaining =
      progress.eta == "Infinity"
        ? "--"
        : prettyMiliseconds(progress.eta * 1000);

    entry.querySelector("#done")!.textContent = prettyBytes(progress.doneBytes);
    entry.querySelector("#speed")!.textContent = prettyBytes(progress.avgSpeed) + "/s";
    entry.querySelector("#eta")!.textContent = timeRemaining;

    // Progress Bar
    // Progress Type: Bytes
    if (entry.dataset.progressMode == "0") {
      const progressBar = entry?.querySelector("#progress-bytes");
      if (progressBar) {
        progressBar.setAttribute("value", progress.percent);
        progressBar.textContent = Math.round(progress.percent * 100) + "%";
      }
    }
    // Progress Type: Segments
    else {
      let progressBar = entry.querySelector("#progress-segments");

      for (let i = 0; i < progress.segmentsStatus.length; i++)
        progressBar?.querySelector(`#progress-segment-${i}`)?.setAttribute("data-state", progress?.segmentsStatus[i] ?? "");
    }

    // Progress Value
    entry.querySelector("#progress-value")!.textContent = Math.round(progress.percent * 100) + "%";
  }
}

function updateSize(id: string, size: number, progressMode: number) {
  let entry = findContainer(id);
  if (!entry)
    return;

  entry.dataset.size = size.toString();
  if (entry.querySelector("#total")!.textContent != "ENCRYPTED")
    entry.querySelector("#total")!.textContent = sizeToString(size, progressMode);

  // Progress
  // Show progress mode progress tracker
  entry.querySelector(`.progress-mode-${progressMode}`)?.classList.remove("is-hidden");

  // Fill segments progress trackers for segments progress bar
  if (progressMode == 1) {
    let progressBar = entry.querySelector("#progress-segments")!;
    for (let i = 0; i < size; i++)
      progressBar.innerHTML += `<span id='progress-segment-${i}' data-state=''></span>`;
  }
}

function updateVideoTracks(id: string, tracks: string[], selected: number) {
  let entry = findContainer(id);
  if (!entry)
    return;   // signals of items not (yet) listed, e.g. a file whose size is being checked
  entry!.querySelector("#tracksVideo")!.innerHTML = "";
  tracks?.forEach((quality: string, index: number) => entry!.querySelector("#tracksVideo")!.innerHTML += `<option value="${index}" ${index == selected ? "selected" : ""}>${quality}</option>`)
}
function updateAudioTracks(id: string, tracks: string[], selected: number) {
  let entry = findContainer(id);
  if (!entry)
    return;
  entry!.querySelector("#tracksAudio")!.innerHTML = "";
  tracks?.forEach((quality: string, index: number) => entry!.querySelector("#tracksAudio")!.innerHTML += `<option value="${index}" ${index == selected ? "selected" : ""}>${quality}</option>`)
}

function updateSubtitleTracks(id: string, tracks: string[] | undefined, selected: number | undefined) {
  const select = findContainer(id)?.querySelector<HTMLSelectElement>("#tracksSubs");
  if (!select)
    return;
  select.innerHTML = "";
  // only items with subtitle renditions show the list
  select.style.display = tracks && tracks.length > 0 ? "" : "none";
  if (!tracks || tracks.length === 0)
    return;
  for (const [index, name] of [[-1, "No subtitles"] as const, ...tracks.map((t, i) => [i, "Subtitles: " + t] as const)]) {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = name;
    option.selected = index === (selected ?? -1);
    select.appendChild(option);
  }
}

/** The page uses EME (or the manifest declares protection): show it; the stream is probably not downloadable. */
function markDrm(id: string) {
  const name = findContainer(id)?.querySelector("#name");
  if (!name || name.parentElement?.querySelector(".drm-mark"))
    return;
  const mark = document.createElement("span");
  mark.className = "drm-mark tag is-warning is-light ml-1";
  mark.textContent = "DRM";
  mark.title = "The page uses DRM (EME); this stream is probably protected and cannot be downloaded.";
  name.after(mark);
}

function onDownloadComplete(id: string, filename: string) { }

function onDownloadFail(id: string) {
  console.error(
    "Error encountered while downloading:",
    findContainer(id)?.querySelector("#name")?.textContent);
}

function refreshUI() {
  document.querySelectorAll<HTMLElement>(".entry").forEach(e => e.updateVisiblity());
}

function fill() {
  panel?.querySelectorAll("*").forEach(e => e.classList.contains(".is-persistent") && e.remove());

  // Tabs UI
  document.querySelectorAll(".tabs li").forEach(e => e.addEventListener("click", function (this: HTMLElement) {
    document.querySelector(".tabs li.is-active")?.classList.remove("is-active");
    this.classList.add("is-active");
  }));

  document.querySelectorAll(".category").forEach(e => addEventListener("click", refreshUI));

  // Clear Button Action
  document.querySelector("#clearButton")?.addEventListener("click", () => {
    document.querySelectorAll<HTMLElement>(".entry").forEach(e => {
      if (e.dataset.filter != Filter.ACTIVE) {
        port.postMessage({
          type: "remove",
          data: {
            downloadId: e.dataset.id
          }
        });
        e.remove();
      }
    });
  });

  // Logs UI
  document.querySelector("#logButton")?.addEventListener("click", () => {
    port.postMessage({ type: "sendLogs" });
  });

  // Filters UI
  document.querySelectorAll(".filter").forEach(e => addEventListener("click", refreshUI));

  // Light Mode/Dark Mode
  browser.storage.local.get().then(value => {
    let theme = value.theme;

    if (!theme)
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

    if (theme == "light") {
      document.body.classList.remove("dark-mode");
      document.querySelectorAll(".toggleTheme").forEach(
        icon => icon.classList.toggle("is-hidden")
      )
    }
  })

  document.querySelectorAll(".toggleTheme").forEach(e => {
    e.addEventListener("click", (() => {
      document.querySelectorAll(".toggleTheme").forEach(
        icon => icon.classList.toggle("is-hidden")
      );
      document.body.classList.toggle("dark-mode");
      browser.storage.local.set({
        theme: document.body.classList.contains("dark-mode") ? "dark" : "light"
      });
    }).bind(e))
  })

  // Threads UI
  browser.storage.local.get().then(value => {
    if (value.threads)
      document.querySelector("#threads-input")?.setAttribute("value", value.threads.toString());
  })
  document.querySelector("#threads-plus")?.addEventListener("click", () => {
    let threads = Number(document.querySelector("#threads-input")?.getAttribute("value"));
    threads++;
    document.querySelector("#threads-input")?.setAttribute("value", threads.toString());
    browser.storage.local.set({
      threads: threads
    });
  })
  document.querySelector("#threads-minus")?.addEventListener("click", () => {
    let threads = Number(document.querySelector("#threads-input")?.getAttribute("value"));
    threads--;
    document.querySelector("#threads-input")?.setAttribute("value", threads.toString());
    browser.storage.local.set({
      threads: threads
    });
  })

  // Show the current tab's items when it has any (as long as the user did not pick a category)
  defaultToActiveTab();

  // Start receiving signals on load
  port = browser.runtime.connect({ name: "popup" });

  // Attach signal handlers
  port.onMessage.addListener(signalListener);
}

let categoryPicked = false;
document.addEventListener("click", e => { if ((e.target as HTMLElement)?.closest?.(".category")) categoryPicked = true; }, true);
let activeTabId: number | undefined;
browser.tabs.query({ currentWindow: true, active: true }).then(t => { activeTabId = t[0]?.id; });

function defaultToActiveTab() {
  const pick = () => {
    if (categoryPicked || activeTabId === undefined || !document.querySelector(`.entry[data-tab="${activeTabId}"]`))
      return;
    if (document.querySelector("#category-activeTab")?.classList.contains("is-active"))
      return;
    document.querySelector(".tabs li.is-active")?.classList.remove("is-active");
    document.querySelector("#category-activeTab")?.classList.add("is-active");
    refreshUI();
  };
  // entries arrive over the port shortly after opening
  for (const ms of [50, 300, 1000])
    setTimeout(pick, ms);
}

function showLogs(logs: string[]) {
  navigator.clipboard.writeText(logs.join("\n").toString());
}

document.addEventListener("DOMContentLoaded", fill); // fill on ready

var port: Browser.runtime.Port;

let signalListener = (signal: any) => {
  switch (signal.type) {
    case "entryAdded":
      addEntry(signal.data.entry);
      break;
    case "entryFetched":
      changeName(signal.data.downloadId, signal.data.name);
      updateSize(signal.data.downloadId, signal.data.size, signal.data.progressMode);
      updateVideoTracks(signal.data.downloadId, signal.data.qualities, signal.data.selected?.video ?? 0);
      updateAudioTracks(signal.data.downloadId, signal.data.audioQualities, signal.data.selected?.audio ?? 0);
      updateSubtitleTracks(signal.data.downloadId, signal.data.subtitles, signal.data.selected?.subtitle);
      break;
    case "entryRemoved":
      findContainer(signal.data.downloadId)?.remove();
      break;
    case "drmChanged":
      markDrm(signal.data.downloadId);
      break;
    case "stateChanged":
      updateState(signal.data.downloadId, signal.data.state);
      break;
    case "sizeChanged":
      updateSize(signal.data.downloadId, signal.data.size, signal.data.progressMode);
      break;
    case "progressChanged":
      updateProgress(signal.data.downloadId, signal.data.progress);
      break;
    case "downloadCompleted":
      onDownloadComplete(
        signal.data.downloadId,
        signal.data.filename,
      );
      break;
    case "downloadFailed":
      onDownloadFail(signal.data.downloadId);
      break;
    case "refresh":
      fill();
      break;
    case "logs":
      showLogs(signal.data);
      break;
  }
}

// Stop receiving signals on unload
window.addEventListener("unload", () => port.disconnect());



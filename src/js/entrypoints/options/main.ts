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
import {
  checkRule, exportRules, LIMITS, loadRules, newRuleId, normDomain, parseRulesFile, PRESET, RULES_KEY, saveRules,
  type HideRule, type RuleError, type Rules
} from "../../hiderules";
import { has, loadCaps } from "../../caps";
import { ACTIVE_KEY, loadActive } from "../../history";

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
  field<HTMLSelectElement>("avOutput").value = s.avOutput;
  field<HTMLSelectElement>("toolbarClick").value = s.toolbarClick;
  field("contextMenu").checked = s.contextMenu;
  field("thumbnails").checked = s.thumbnails;
  field("listingTab").checked = s.listingTab;
  field("keepPartialDays").value = String(s.keepPartialDays);
  field("keepPartialMB").value = String(s.keepPartialMB);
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
    outputFormat: field<HTMLSelectElement>("outputFormat").value,
    avOutput: field<HTMLSelectElement>("avOutput").value,
    toolbarClick: field<HTMLSelectElement>("toolbarClick").value,
    contextMenu: field("contextMenu").checked,
    thumbnails: field("thumbnails").checked,
    listingTab: field("listingTab").checked,
    keepPartialDays: field("keepPartialDays").value,
    keepPartialMB: field("keepPartialMB").value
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

// ---- hide rules and sites without detection (hiderules.ts) --------------------------------------------------------
// This page only edits the stored rules. The background applies them.

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
let rules: Rules = { blocked: [], hide: [], presetOff: [] };

const errText = (e: RuleError) => t(e.key, e.detail);

function rulesStatus(text: string, bad = false) {
  const s = $("#rulesStatus");
  s.textContent = text;
  s.classList.toggle("bad", bad);
}

async function storeRules(r: Rules) {
  rules = r;
  await saveRules(r);
  drawRules();
}

function li(label: Node[], on: boolean | undefined, onToggle: ((v: boolean) => void) | undefined, onRemove: (() => void) | undefined): HTMLLIElement {
  const item = document.createElement("li");
  const lab = document.createElement("label");
  if (onToggle) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = !!on;
    box.setAttribute("aria-label", t("optRuleOn"));
    box.addEventListener("change", () => onToggle(box.checked));
    lab.append(box);
  }
  lab.append(...label);
  item.append(lab);
  if (onRemove) {
    const del = document.createElement("button");
    del.type = "button";
    del.className = "remove";
    del.textContent = t("optRemove");
    del.addEventListener("click", onRemove);
    item.append(del);
  }
  return item;
}

function ruleLabel(r: HideRule): Node[] {
  const code = document.createElement("code");
  code.textContent = r.pattern;
  code.title = r.pattern;
  const what = document.createElement("span");
  what.className = "what";
  const type = { text: "ruleTypeText", glob: "ruleTypeGlob", regex: "ruleTypeRegex" }[r.type];
  what.textContent = [t(type), r.minSize > 0 ? t("ruleSmaller", Math.round(r.minSize / 1024)) : ""].filter(Boolean).join(", ");
  return [code, what];
}

function none(key: string): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "none";
  item.textContent = t(key);
  return item;
}

function drawRules() {
  $("#blockedList").replaceChildren(...rules.blocked.map(d => {
    const code = document.createElement("code");
    code.textContent = d;
    return li([code], undefined, undefined, () => void storeRules({ ...rules, blocked: rules.blocked.filter(x => x !== d) }));
  }));
  if (!rules.blocked.length)
    $("#blockedList").append(none("optNoSites"));
  $("#hideList").replaceChildren(...rules.hide.map(r => li(ruleLabel(r), r.enabled,
    on => void storeRules({ ...rules, hide: rules.hide.map(x => x.id === r.id ? { ...x, enabled: on } : x) }),
    () => void storeRules({ ...rules, hide: rules.hide.filter(x => x.id !== r.id) }))));
  if (!rules.hide.length)
    $("#hideList").append(none("optNoRules"));
  $("#presetList").replaceChildren(...PRESET.map(r => li(ruleLabel(r), !rules.presetOff.includes(r.id),
    on => void storeRules({ ...rules, presetOff: on ? rules.presetOff.filter(x => x !== r.id) : [...rules.presetOff, r.id] }), undefined)));
  for (const [ul, ids] of [["#hideList", rules.hide.map(r => r.id)], ["#presetList", PRESET.map(r => r.id)]] as const)
    [...$(ul).children].forEach((el, i) => { if (ids[i]) (el as HTMLElement).dataset.id = ids[i]; });
}

/** Export through the downloads API: a JSON file in the download folder. Without the API: a link (a user action). */
async function exportFile() {
  const url = URL.createObjectURL(new Blob([exportRules(rules)], { type: "application/json" }));
  try {
    if (has("downloads"))
      await browser.downloads.download({ url, filename: "libre-streamdl-rules.json", conflictAction: "uniquify" });
    else
      Object.assign(document.createElement("a"), { href: url, download: "libre-streamdl-rules.json" }).click();
    rulesStatus(t("optExported"));
  } catch (e: any) {
    rulesStatus(String(e?.message ?? e), true);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

async function importFile(file: File) {
  // Do not read a big file into memory.
  if (file.size > LIMITS.fileBytes) {
    rulesStatus(t("importTooBig", LIMITS.fileBytes / 1024), true);
    return;
  }
  const r = parseRulesFile(await file.text());
  if (r.error) {
    rulesStatus(errText(r.error), true);
    return;
  }
  await storeRules(r.rules!);
  rulesStatus(t("optImported", r.rules!.blocked.length, r.rules!.hide.length));
}

async function wireRules() {
  rules = await loadRules();
  drawRules();
  browser.storage.onChanged.addListener(async (c: any, area: string) => {
    if (area === "local" && c[RULES_KEY]) {
      rules = await loadRules();
      drawRules();
    }
  });
  $("#addSite").addEventListener("submit", ev => {
    ev.preventDefault();
    const input = $<HTMLInputElement>("#siteInput");
    const d = normDomain(input.value);
    if (!d) {
      rulesStatus(t("domainBad", input.value), true);
      return;
    }
    input.value = "";
    rulesStatus("");
    if (!rules.blocked.includes(d))
      void storeRules({ ...rules, blocked: [...rules.blocked, d] });
  });
  $("#addRule").addEventListener("submit", ev => {
    ev.preventDefault();
    const kib = $<HTMLInputElement>("#ruleMinSize").value.trim();
    const rule: HideRule = {
      id: newRuleId(), type: $<HTMLSelectElement>("#ruleType").value as HideRule["type"],
      pattern: $<HTMLInputElement>("#rulePattern").value.trim(), minSize: kib ? Math.round(Number(kib) * 1024) : 0, enabled: true
    };
    const err = checkRule(rule) ?? (rules.hide.length >= LIMITS.rules ? { key: "importTooMany", detail: String(LIMITS.rules) } : null);
    $("#ruleError").textContent = err ? errText(err) : "";
    if (err)
      return;
    $<HTMLInputElement>("#rulePattern").value = "";
    $<HTMLInputElement>("#ruleMinSize").value = "";
    void storeRules({ ...rules, hide: [...rules.hide, rule] });
  });
  $("#exportRules").addEventListener("click", () => void exportFile());
  const input = $<HTMLInputElement>("#importRules");
  input.addEventListener("change", () => {
    const f = input.files?.[0];
    input.value = "";
    if (f)
      void importFile(f);
  });
}

// ---- kept partial downloads (Engine.recover) ------------------------------------------------------------------------
// The engine stores them with the running downloads. Only the engine deletes them, so the button asks the background.

async function drawKept() {
  const kept = (await loadActive()).filter(r => r.state === "INTERRUPTED" && r.kept);
  const mb = kept.reduce((n, r) => n + r.kept!.bytes, 0) / 1e6;
  $("#keptInfo").textContent = t("optKeptInfo", kept.length, mb.toFixed(1));
  $<HTMLButtonElement>("#clearKept").disabled = kept.length === 0;
}

function wireKept() {
  void drawKept();
  browser.storage.onChanged.addListener((c: any, area: string) => {
    if (area === "local" && c[ACTIVE_KEY])
      void drawKept();
  });
  $("#clearKept").addEventListener("click", () => {
    void browser.runtime.sendMessage({ type: "clearKept" }).catch(e => console.error("clearKept:", e));
  });
}

// ---- keyboard shortcuts (manifest "commands") -----------------------------------------------------------------------

const COMMAND_TEXT: Record<string, string> = {
  _execute_action: "cmdExecute", _execute_browser_action: "cmdExecute",
  "open-list": "cmdOpenList", "download-first": "cmdDownloadFirst", "download-all": "cmdDownloadAll"
};

/** The keys as the browser has them now: the user can change them. */
async function drawShortcuts() {
  // Firefox for Android has no keyboard shortcuts.
  $("#shortcutsBlock").hidden = !has("commands");
  if (!has("commands"))
    return;
  const list = await Promise.resolve().then(() => browser.commands.getAll()).catch(() => []);
  $("#shortcuts").replaceChildren(...list.map(c => {
    const item = document.createElement("li");
    const what = document.createElement("span");
    what.textContent = t(COMMAND_TEXT[c.name!] ?? c.name!);
    const keys = document.createElement("code");
    keys.textContent = c.shortcut || t("shortcutNone");
    item.dataset.command = c.name;
    item.append(what, keys);
    return item;
  }));
  const cmds: any = browser.commands;
  const button = $<HTMLButtonElement>("#shortcutSettings");
  // The list is drawn again when the APIs change (test builds). One click handler only.
  if (button.dataset.wired)
    return;
  button.dataset.wired = "1";
  // Firefox 137 and later has openShortcutSettings. Chromium has a page for it. Other Firefox versions get the path as text.
  if (typeof cmds.openShortcutSettings === "function")
    button.addEventListener("click", () => void cmds.openShortcutSettings());
  else if (import.meta.env.CHROME)
    button.addEventListener("click", () => void browser.tabs.create({ url: "chrome://extensions/shortcuts" }));
  else {
    button.hidden = true;
    $("#shortcutsFirefox").hidden = false;
  }
}

/** Hides the settings of APIs that this browser does not have (caps.ts, docs/ANDROID.md). */
function applyCaps() {
  const noDownloads = !has("downloads");
  $("#noDownloadsApi").hidden = !noDownloads;
  for (const id of ["#subfolderRow", "#subfolderHint", "#saveAsRow"])
    $(id).hidden = noDownloads;
  $("#contextMenuRow").hidden = !has("contextMenus");
  void drawShortcuts().catch(e => console.error("shortcut list:", e));
}

async function main() {
  // Test builds: the tests can remove APIs. Then the page changes at once.
  await loadCaps(applyCaps);
  localize();
  show(await loadSettings());
  // The shortcut list is not awaited: a problem with it must not stop the settings.
  applyCaps();
  await wireRules();
  wireKept();
  form.addEventListener("change", () => void save());
  form.addEventListener("input", ev => { if ((ev.target as HTMLElement).id === "filenameTemplate" || (ev.target as HTMLElement).id === "subfolder") example(read()); });
  form.addEventListener("submit", ev => { ev.preventDefault(); void save(); });
  document.querySelector("#reset")!.addEventListener("click", async () => {
    show({ ...DEFAULTS });
    await save();
  });
}

void main();

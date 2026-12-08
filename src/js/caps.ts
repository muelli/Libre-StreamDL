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

// Browser APIs that can be missing. Firefox for Android has no context menu, no shortcuts and no windows,
// and maybe no downloads API (docs/ANDROID.md). We test for the API, never for the user agent.

// Vite sets this (wxt.config.ts). It is true only in test builds.
declare const __STREAMDL_TEST__: boolean;

/** The APIs that docs/ANDROID.md lists as missing or unsure on Firefox for Android. */
export const OPTIONAL = ["contextMenus", "commands", "windows", "downloads", "downloads.show", "downloads.open", "downloads.search"] as const;
export type Optional = typeof OPTIONAL[number];

/** Test builds only: APIs that the tests removed (storage key below). */
let removed = new Set<string>();

function lookup(path: string): any {
  let node: any = browser;
  for (const key of path.split("."))
    node = node?.[key];
  return node;
}

/**
 * Firefox for Android 162 has the `downloads` namespace but its functions fail with "Not implemented", and
 * `downloads.download` never answers. `probeDownloads` finds this out once. Then the API counts as missing.
 */
let downloadsStub = false;
let probe: Promise<void> | undefined;
export function probeDownloads(again = false): Promise<void> {
  if (again)
    probe = undefined;
  return probe ??= (async () => {
    downloadsStub = false;
    try {
      await lookup("downloads.search")?.({ limit: 1 });
    } catch (e: any) {
      downloadsStub = /not implemented/i.test(String(e?.message ?? e));
    }
  })();
}

/** The API object or function at `path` ("downloads.show"), or undefined when the browser does not have it. */
export function api(path: string): any {
  if (downloadsStub && (path === "downloads" || path.startsWith("downloads.")))
    return undefined;
  if (__STREAMDL_TEST__ && [...removed].some(r => path === r || path.startsWith(r + ".")))
    return undefined;
  try {
    return lookup(path);
  } catch {
    return undefined;
  }
}

/** True when the browser has this API (a namespace or a function). */
export function has(path: Optional): boolean {
  const v = api(path);
  return typeof v === "function" || (typeof v === "object" && v !== null);
}

/** What this browser has, for the test API and the options page. */
export function report(): Record<Optional, boolean> {
  return Object.fromEntries(OPTIONAL.map(p => [p, has(p)])) as Record<Optional, boolean>;
}

/** Test builds only: the APIs to remove in this page now. */
export function apply(v: unknown) {
  if (__STREAMDL_TEST__)
    removed = new Set(Array.isArray(v) ? v.map(String) : []);
}

/**
 * Test builds only: reads the list of APIs to remove (it simulates Firefox for Android in Chromium).
 * `changed` runs when the list changes. Release builds do nothing here.
 */
export async function loadTestSwitch(changed?: () => void): Promise<void> {
  if (__STREAMDL_TEST__) {
    const KEY = "__streamdlTestMissing";
    try {
      apply((await browser.storage.local.get(KEY))[KEY]);
    } catch { }
    browser.storage.onChanged.addListener((c: any, area: string) => {
      if (area === "local" && c[KEY]) {
        apply(c[KEY].newValue);
        changed?.();
      }
    });
  }
}

/** Page start: the probe and the test switch. `changed` runs when the list of missing APIs changes. */
export async function loadCaps(changed?: () => void): Promise<void> {
  await probeDownloads();
  await loadTestSwitch(changed);
}

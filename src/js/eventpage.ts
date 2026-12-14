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

// Firefox MV3: the background is an event page. Firefox stops it after 30 s without events or API calls
// (pref extensions.background.idle.timeout) and starts it again for the next event.
// This module keeps what must survive: the page state (storage.session) and the running downloads (a keepalive).
// The engine runs in the event page itself: it can use Workers and Blob URLs, and Firefox has no offscreen document.
// A hidden extension page would show as a tab or window. The event page needs nothing else.

import type { TabsState } from "./engine/Engine";

declare const __STREAMDL_TEST__: boolean;

/** True in the Firefox MV3 build. */
export const EVENT_PAGE = !import.meta.env.CHROME && import.meta.env.MANIFEST_VERSION === 3;

/** Firefox stops an idle event page after 30 s. A call every 10 s keeps a page that downloads. */
const KEEPALIVE_MS = 10_000;
const ALARM = "streamdl-wake";
const STATE_KEY = "streamdlPage";
const MARKER_KEY = "streamdlBoot";

/** What a new event page needs about the pages of the browser. */
export interface PageState {
  tabs: [number, any][];
  mainNav: [number, string][];
  pageUrl: [number, string][];
  engine?: TabsState;
}

/** storage.session is cleared when the browser stops. The local area needs `clearOnStartup` for that. */
const area = (): Browser.storage.StorageArea => (browser.storage as any).session ?? browser.storage.local;
const isLocal = () => !(browser.storage as any).session;

export interface Boot {
  /** The marker of an earlier page of this browser session was there: the event page woke up. */
  wake: boolean;
  /** Time of the marker that the earlier page set (undefined: none). */
  marker?: number;
  state?: PageState;
}

/** Reads the state and sets the marker. No marker: the browser or the extension just started. */
export async function bootState(): Promise<Boot> {
  const v = await area().get([MARKER_KEY, STATE_KEY]);
  await area().set({ [MARKER_KEY]: Date.now() });
  const wake = typeof v[MARKER_KEY] === "number";
  return { wake, marker: wake ? v[MARKER_KEY] as number : undefined, state: wake ? (v[STATE_KEY] as PageState | undefined) : undefined };
}

let last = "";
export async function writeState(s: PageState) {
  const text = JSON.stringify(s);
  if (text === last)
    return;
  last = text;
  await area().set({ [STATE_KEY]: s });
}

/** Without storage.session the marker would survive a browser restart. Remove it at the start of the browser. */
export function clearOnStartup() {
  if (isLocal())
    browser.runtime.onStartup.addListener(() => void browser.storage.local.remove([MARKER_KEY, STATE_KEY]));
}

// ---- keepalive ---------------------------------------------------------------------------------------------------------

export interface Busy { running: number, pending: number, previews: number }

let tickBusy: (() => Promise<Busy>) | undefined;
let keepaliveMs = KEEPALIVE_MS;
let alarmOn = false;

async function tick() {
  if (!tickBusy)
    return;
  const b = await tickBusy().catch(() => undefined);
  if (!b)
    return;
  // Any extension API call counts as activity for the idle timer.
  if (b.running > 0 || b.previews > 0)
    await browser.runtime.getPlatformInfo().catch(() => { });
  // A page that stopped anyway (low memory, a crash): the alarm starts it again. The start continues the downloads.
  const need = b.running > 0 || b.pending > 0;
  if (need && !alarmOn) {
    alarmOn = true;
    if (!await browser.alarms.get(ALARM))
      await browser.alarms.create(ALARM, { periodInMinutes: 1 });
  } else if (!need && alarmOn) {
    alarmOn = false;
    await browser.alarms.clear(ALARM);
  }
}

/**
 * Wake-up by the alarm: look at once, and stop the alarm when nothing is left to do.
 * Call it in the first turn of the page. Firefox wakes a stopped page only for listeners that exist from the start.
 */
export function listenAlarm() {
  browser.alarms.onAlarm.addListener(a => { if (a.name === ALARM) void tick(); });
}

/** Runs the keepalive: `busy` says what the engine does. Test builds can change or switch off the interval (storage key). */
export async function startKeepalive(busy: () => Promise<Busy>) {
  tickBusy = busy;
  if (__STREAMDL_TEST__) {
    const v = (await browser.storage.local.get("__streamdlKeepaliveMs")).__streamdlKeepaliveMs;
    if (typeof v === "number")
      keepaliveMs = v;
  }
  if (keepaliveMs > 0)
    setInterval(() => void tick(), keepaliveMs);
  alarmOn = !!await browser.alarms.get(ALARM);
  void tick();
}

/** A download changed state: check now, do not wait for the interval. */
export function keepaliveNow() {
  void tick();
}

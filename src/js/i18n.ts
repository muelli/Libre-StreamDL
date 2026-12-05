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

// Translations through browser.i18n (public/_locales/<lang>/messages.json). A missing message shows its key, so a
// gap is visible instead of an empty label.

export function t(key: string, ...subs: (string | number)[]): string {
  let m = "";
  try {
    m = browser.i18n.getMessage(key as any, subs.map(String));
  } catch { }
  return m || key;
}

/** Fill elements marked data-i18n (text), data-i18n-title, data-i18n-aria (aria-label), data-i18n-placeholder. */
export function localize(root: ParentNode = document) {
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n]"))
    el.textContent = t(el.dataset.i18n!);
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-title]")) {
    el.title = t(el.dataset.i18nTitle!);
    if (!el.hasAttribute("aria-label") && !el.textContent?.trim())
      el.setAttribute("aria-label", el.title);
  }
  for (const el of root.querySelectorAll<HTMLElement>("[data-i18n-aria]"))
    el.setAttribute("aria-label", t(el.dataset.i18nAria!));
  for (const el of root.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]"))
    el.placeholder = t(el.dataset.i18nPlaceholder!);
  try {
    document.documentElement.lang = browser.i18n.getUILanguage().split("-")[0] || "en";
  } catch { }
}

/** Light/dark: the system's unless the settings say otherwise. */
export function applyTheme(theme: string | undefined) {
  if (theme === "light" || theme === "dark")
    document.documentElement.dataset.theme = theme;
  else
    delete document.documentElement.dataset.theme;
}

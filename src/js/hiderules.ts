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

// Hide rules and sites without detection, in storage.local under RULES_KEY (not with the history).
// Rules come from the user or from an imported file. Thus all input is checked here, also a stored value.
// A regular expression from a file can block the background for a long time. safeRegex refuses such patterns.

import { PRESET } from "../hidepreset";

export type RuleType = "text" | "glob" | "regex";

export interface HideRule {
  id: string;
  type: RuleType;
  pattern: string;
  /** Bytes. 0: hide all matches. Else hide a match only when its known size is smaller. */
  minSize: number;
  enabled: boolean;
}

export interface Rules {
  /** Page hosts without detection. "example.org" also covers its subdomains. */
  blocked: string[];
  /** User rules. The shipped rules are in src/hidepreset.ts. */
  hide: HideRule[];
  /** Ids of shipped rules that the user switched off. */
  presetOff: string[];
}

export const RULES_KEY = "hideRules";
export const FILE_FORMAT = "libre-streamdl-rules";
export const LIMITS = { fileBytes: 64 * 1024, rules: 200, domains: 500, pattern: 200, url: 2048, minSize: 1 << 30 };
export const EMPTY_RULES: Rules = { blocked: [], hide: [], presetOff: [] };
export { PRESET };

/** A rule problem: a message key (messages.json) and the text that it is about. */
export interface RuleError { key: string, detail: string }

/** Lower case host name, without "www." and a trailing dot. Null when it is not a host name. */
export function normDomain(text: string): string | null {
  let h = String(text ?? "").trim().toLowerCase();
  try { if (/^[a-z][a-z0-9+.-]*:\/\//.test(h)) h = new URL(h).hostname; } catch { return null; }
  h = h.replace(/\.$/, "").replace(/^www\./, "");
  return h.length <= 253 && /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(h) ? h : null;
}

/** True when the page URL is on a blocked host or one of its subdomains. */
export function isBlocked(rules: Rules, pageUrl: string | undefined): boolean {
  if (!pageUrl || rules.blocked.length === 0)
    return false;
  let host: string;
  try { host = new URL(pageUrl).hostname.toLowerCase(); } catch { return false; }
  return rules.blocked.some(d => host === d || host.endsWith("." + d));
}

/**
 * Null when the pattern is safe, else the reason. The match time of a refused pattern can grow very fast with the
 * URL length (catastrophic backtracking). Refused:
 * - a repeated group with a quantifier or "|" in it: (a+)+, (a|ab)*;
 * - two repeated parts next to each other, with only optional parts between them: .*.*, \d+\d*;
 * - back references, and more than MAX_REPEATS repeated parts.
 */
export function safeRegex(p: string): string | null {
  const MAX_REPEATS = 8;
  // A frame for each open group. adj: the last required part is a repeated part. start: adj at the group start.
  type Frame = { quant: boolean, alt: boolean, adj: boolean, pending: boolean, start: boolean };
  const stack: Frame[] = [{ quant: false, alt: false, adj: false, pending: false, start: false }];
  let last: Frame | null = null;   // the group that closed just before, for its quantifier
  let repeats = 0;
  const atom = (f: Frame) => { f.pending = f.adj; f.adj = false; last = null; };
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    const top = stack[stack.length - 1];
    if (c === "\\") {
      if (/[1-9k]/.test(p[i + 1] ?? ""))
        return "back reference";
      i++;
      // Anchors and boundaries match no text.
      if (!/[bB]/.test(p[i] ?? "")) atom(top);
      continue;
    }
    if (c === "^" || c === "$")
      continue;
    if (c === "[") {
      i++;
      if (p[i] === "^") i++;
      if (p[i] === "]") i++;
      while (i < p.length && p[i] !== "]") { if (p[i] === "\\") i++; i++; }
      atom(top);
      continue;
    }
    if (c === "(") {
      atom(top);
      stack.push({ quant: false, alt: false, adj: top.pending, pending: false, start: top.pending });
      // (?: (?= (?! (?<= (?<! (?<name>
      if (p[i + 1] === "?") {
        const m = p.slice(i + 1).match(/^\?(:|=|!|<=|<!|<[A-Za-z_][A-Za-z0-9_]*>)/);
        if (m) i += m[0].length;
      }
      continue;
    }
    if (c === ")") {
      if (stack.length === 1)
        return "unbalanced )";
      const g = stack.pop()!;
      const parent = stack[stack.length - 1];
      parent.quant ||= g.quant;
      parent.adj = g.adj && !g.alt;
      last = g;
      continue;
    }
    if (c === "|") {
      top.alt = true;
      top.adj = top.start;
      last = null;
      continue;
    }
    const q = c === "*" || c === "+" || c === "?" ? c : c === "{" ? p.slice(i).match(/^\{(\d+)(,(\d*))?\}/)?.[0] : undefined;
    if (q) {
      const g = last as Frame | null;
      const optional = q === "?" || /^\{[01](,[01])?\}$/.test(q);
      if (!optional) {
        if (g && (g.quant || g.alt))
          return "nested quantifier";
        if (top.pending)
          return "adjacent quantifiers";
        if (++repeats > MAX_REPEATS)
          return "too many quantifiers";
        top.quant = true;
        top.adj = true;
      } else
        top.adj = top.pending;
      i += q.length - 1;
      if (p[i + 1] === "?") i++;   // lazy
      last = null;
      continue;
    }
    atom(top);
  }
  return stack.length === 1 ? null : "unbalanced (";
}

/** Checks one rule. Returns the problem, or null. */
export function checkRule(r: { type: string, pattern: string, minSize: number }): RuleError | null {
  const pattern = String(r.pattern ?? "");
  if (!["text", "glob", "regex"].includes(r.type))
    return { key: "ruleBadType", detail: String(r.type) };
  if (!pattern.trim())
    return { key: "ruleEmpty", detail: "" };
  if (pattern.length > LIMITS.pattern)
    return { key: "ruleTooLong", detail: pattern.slice(0, 40) + "..." };
  if (!Number.isInteger(r.minSize) || r.minSize < 0 || r.minSize > LIMITS.minSize)
    return { key: "ruleBadSize", detail: String(r.minSize) };
  if (r.type === "regex") {
    try { new RegExp(pattern, "i"); } catch { return { key: "ruleBadRegex", detail: pattern }; }
    const why = safeRegex(pattern);
    if (why)
      return { key: "ruleUnsafeRegex", detail: pattern + " (" + why + ")" };
  }
  return null;
}

let idSeq = 0;
export function newRuleId(): string {
  return "u" + Date.now().toString(36) + (idSeq++).toString(36) + Math.random().toString(36).slice(2, 6);
}

/** Tolerant read of the stored value: bad entries are dropped. */
export function normalizeRules(raw: any): Rules {
  if (!raw || typeof raw !== "object")
    return { ...EMPTY_RULES, blocked: [], hide: [], presetOff: [] };
  const presetIds = new Set(PRESET.map(r => r.id));
  const blocked = [...new Set((Array.isArray(raw.blocked) ? raw.blocked : []).map((d: any) => normDomain(String(d))).filter(Boolean) as string[])].slice(0, LIMITS.domains);
  const hide = (Array.isArray(raw.hide) ? raw.hide : []).filter((r: any) => r && typeof r === "object" && typeof r.pattern === "string")
    .map((r: any) => ({ id: typeof r.id === "string" && /^u[a-z0-9]{1,24}$/.test(r.id) ? r.id : newRuleId(), type: r.type, pattern: r.pattern, minSize: Number(r.minSize ?? 0), enabled: r.enabled !== false }))
    .filter((r: HideRule) => !checkRule(r)).slice(0, LIMITS.rules);
  const presetOff = (Array.isArray(raw.presetOff) ? raw.presetOff : []).map(String).filter((id: string) => presetIds.has(id));
  return { blocked, hide, presetOff: [...new Set<string>(presetOff)] };
}

/** The file for "Export": no ids, so that two exports of the same rules are equal. */
export function exportRules(r: Rules): string {
  return JSON.stringify({
    format: FILE_FORMAT, version: 1, blocked: r.blocked,
    hide: r.hide.map(({ type, pattern, minSize, enabled }) => ({ type, pattern, minSize, enabled })),
    presetOff: r.presetOff
  }, null, 2) + "\n";
}

const keysOk = (o: any, allowed: string[], required: string[]) =>
  o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every(k => allowed.includes(k)) && required.every(k => k in o);

/** Strict read of an imported file. Anything unexpected refuses the whole file. */
export function parseRulesFile(text: string): { rules?: Rules, error?: RuleError } {
  if (new TextEncoder().encode(text).length > LIMITS.fileBytes)
    return { error: { key: "importTooBig", detail: String(LIMITS.fileBytes / 1024) } };
  let o: any;
  try { o = JSON.parse(text); } catch (e: any) { return { error: { key: "importNotJson", detail: String(e?.message ?? e).slice(0, 100) } }; }
  const schema = (detail: string) => ({ error: { key: "importSchema", detail } });
  if (!keysOk(o, ["format", "version", "blocked", "hide", "presetOff"], ["format", "version"]))
    return schema("top level");
  if (o.format !== FILE_FORMAT || o.version !== 1)
    return schema("format/version");
  const blocked = o.blocked ?? [], hide = o.hide ?? [], presetOff = o.presetOff ?? [];
  if (!Array.isArray(blocked) || !Array.isArray(hide) || !Array.isArray(presetOff))
    return schema("lists");
  if (blocked.length > LIMITS.domains || hide.length > LIMITS.rules)
    return { error: { key: "importTooMany", detail: `${LIMITS.domains} / ${LIMITS.rules}` } };
  const domains: string[] = [];
  for (const d of blocked) {
    const n = typeof d === "string" ? normDomain(d) : null;
    if (!n)
      return { error: { key: "domainBad", detail: String(d).slice(0, 80) } };
    domains.push(n);
  }
  const rules: HideRule[] = [];
  for (const r of hide) {
    if (!keysOk(r, ["type", "pattern", "minSize", "enabled"], ["type", "pattern"]) || typeof r.pattern !== "string"
      || (r.minSize !== undefined && typeof r.minSize !== "number") || (r.enabled !== undefined && typeof r.enabled !== "boolean"))
      return schema("hide rule");
    const rule: HideRule = { id: newRuleId(), type: r.type, pattern: r.pattern, minSize: r.minSize ?? 0, enabled: r.enabled ?? true };
    const err = checkRule(rule);
    if (err)
      return { error: err };
    rules.push(rule);
  }
  const presetIds = new Set(PRESET.map(r => r.id));
  if (!presetOff.every((id: any) => typeof id === "string" && presetIds.has(id)))
    return schema("presetOff");
  return { rules: { blocked: [...new Set(domains)], hide: rules, presetOff: [...new Set<string>(presetOff)] } };
}

/** Wildcard match without regular expressions: "*" any text, "?" one character. Time O(text x pattern). */
function globMatch(pattern: string, text: string): boolean {
  let p = 0, t = 0, star = -1, mark = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])) { p++; t++; }
    else if (p < pattern.length && pattern[p] === "*") { star = p++; mark = t; }
    else if (star >= 0) { p = star + 1; t = ++mark; }
    else return false;
  }
  while (p < pattern.length && pattern[p] === "*") p++;
  return p === pattern.length;
}

/** The enabled rules, compiled once for each change of the stored rules. */
export class Matcher {
  private tests: { rule: HideRule, test: (url: string) => boolean }[] = [];

  constructor(readonly rules: Rules) {
    const off = new Set(rules.presetOff);
    for (const rule of [...PRESET.filter(r => !off.has(r.id)), ...rules.hide.filter(r => r.enabled)]) {
      if (checkRule(rule))
        continue;
      const pat = rule.pattern.toLowerCase();
      const re = rule.type === "regex" ? new RegExp(rule.pattern, "i") : undefined;
      this.tests.push({
        rule,
        test: re ? (u => re.test(u)) : rule.type === "glob" ? (u => globMatch(pat, u.toLowerCase())) : (u => u.toLowerCase().includes(pat))
      });
    }
  }

  /** The rule that hides a media URL of this size, or undefined. */
  hiddenBy(url: string, size: number | null | undefined): HideRule | undefined {
    const u = String(url).slice(0, LIMITS.url);
    for (const { rule, test } of this.tests) {
      if (rule.minSize > 0 && !(typeof size === "number" && size >= 0 && size < rule.minSize))
        continue;
      if (test(u))
        return rule;
    }
    return undefined;
  }
}

export async function loadRules(): Promise<Rules> {
  return normalizeRules((await browser.storage.local.get(RULES_KEY))[RULES_KEY]);
}

export async function saveRules(r: Rules): Promise<void> {
  await browser.storage.local.set({ [RULES_KEY]: normalizeRules(r) });
}

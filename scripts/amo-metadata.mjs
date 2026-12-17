#!/usr/bin/env node
// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Builds the JSON for `web-ext sign --amo-metadata` from store/amo-metadata.json (the one source of the AMO listing text),
// the release notes of the version from CHANGELOG.md and the privacy policy from PRIVACY.md.
//   node scripts/amo-metadata.mjs [tag] > amo-metadata.json    (default tag: v<version of package.json>)
//   node scripts/amo-metadata.mjs --check                       (only validate; used by CI and release-check)

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { changelogSection, amoReleaseNotes } from "./changelog-section.mjs";

const LOCALES = ["en-US", "de"];
// Limits of the AMO listing. name and summary are from the AMO developer hub; the others are local safety limits.
const LIMITS = { name: 50, summary: 250, description: 15000, release_notes: 10000, approval_notes: 10000, tags: 20 };

export function buildMetadata({ source, changelog, privacy, version }) {
  const m = structuredClone(source);
  const section = changelogSection(changelog, version);
  if (!section) throw new Error(`CHANGELOG.md has no section "## ${version}"`);
  const notes = amoReleaseNotes(section);
  if (!notes) throw new Error(`CHANGELOG.md section ${version} has no "### Release notes (for AMO)" part`);
  m.version = { ...m.version, release_notes: { "en-US": notes } };
  m.privacy_policy = { "en-US": privacy.trim() };
  return m;
}

// List of problems; empty when the metadata is fine
export function validate(m) {
  const p = [];
  const need = (cond, msg) => { if (!cond) p.push(msg); };
  need(m.default_locale === "en-US", "default_locale must be en-US");
  for (const f of ["name", "summary", "description", "homepage", "support_url"]) {
    for (const l of LOCALES) {
      const v = m[f]?.[l];
      need(typeof v === "string" && v.trim() !== "", `${f}.${l} is missing`);
      if (LIMITS[f] && typeof v === "string") need(v.length <= LIMITS[f], `${f}.${l} has ${v.length} characters, the limit is ${LIMITS[f]}`);
    }
    for (const l of Object.keys(m[f] ?? {})) need(LOCALES.includes(l), `${f}.${l}: unknown locale`);
  }
  for (const f of ["homepage", "support_url"])
    for (const l of LOCALES) need(/^https:\/\/[^\s]+$/.test(m[f]?.[l] ?? ""), `${f}.${l} must be an https URL`);
  need(Array.isArray(m.categories?.firefox) && m.categories.firefox.length > 0 && m.categories.firefox.length <= 2, "categories.firefox needs 1 or 2 slugs");
  for (const c of m.categories?.firefox ?? []) need(/^[a-z-]+$/.test(c), `category ${c} is not a slug`);
  need(Array.isArray(m.tags) && m.tags.length > 0 && m.tags.length <= LIMITS.tags, `tags needs 1 to ${LIMITS.tags} entries`);
  need(new Set(m.tags).size === m.tags?.length, "tags has duplicates");
  need(m.requires_payment === false, "requires_payment must be false");
  need(m.is_experimental === false, "is_experimental must be false");
  const v = m.version ?? {};
  need(v.custom_license || v.license, "version needs license or custom_license");
  need(!(v.custom_license && v.license), "version has license and custom_license (only one)");
  for (const l of LOCALES) {
    need(!v.custom_license || (v.custom_license.name?.[l] && v.custom_license.text?.[l]), `version.custom_license name and text for ${l} are missing`);
  }
  need(typeof v.approval_notes === "string" && v.approval_notes.trim() !== "", "version.approval_notes is missing");
  need((v.approval_notes ?? "").length <= LIMITS.approval_notes, "version.approval_notes is too long");
  if ("release_notes" in v) {
    need(typeof v.release_notes?.["en-US"] === "string" && v.release_notes["en-US"] !== "", "version.release_notes.en-US is empty");
    need((v.release_notes?.["en-US"] ?? "").length <= LIMITS.release_notes, "version.release_notes is too long");
  }
  if ("privacy_policy" in m) need(typeof m.privacy_policy?.["en-US"] === "string" && m.privacy_policy["en-US"] !== "", "privacy_policy.en-US is empty");
  const text = JSON.stringify(m);
  need(!/TODO|PLACEHOLDER/.test(text), "the metadata still has TODO or PLACEHOLDER");
  need(!/—/.test(text), "the metadata has an em-dash");
  return p;
}

export function loadAndBuild(version) {
  return buildMetadata({
    source: JSON.parse(fs.readFileSync("store/amo-metadata.json", "utf8")),
    changelog: fs.readFileSync("CHANGELOG.md", "utf8"),
    privacy: fs.readFileSync("PRIVACY.md", "utf8"),
    version,
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];
  const pkgVersion = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
  const version = arg && arg !== "--check" ? arg.replace(/^v/, "") : pkgVersion;
  if (version !== pkgVersion) { console.error(`tag version ${version} != package.json ${pkgVersion}`); process.exit(1); }
  let m;
  try { m = loadAndBuild(version); } catch (e) { console.error("amo-metadata: " + e.message); process.exit(1); }
  const problems = validate(m);
  if (problems.length) { console.error("amo-metadata FAILED:\n- " + problems.join("\n- ")); process.exit(1); }
  if (arg === "--check") console.error(`amo-metadata ok: ${version}, summary ${m.summary["en-US"].length}/${m.summary.de.length}, description ${m.description["en-US"].length} characters`);
  else process.stdout.write(JSON.stringify(m, null, 2) + "\n");
}

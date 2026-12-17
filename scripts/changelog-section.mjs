#!/usr/bin/env node
// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Prints the CHANGELOG.md section of one version (without its "## " line), for the GitHub Release notes.
// Usage: node scripts/changelog-section.mjs [version]   (default: version of package.json; a leading "v" is removed)

import fs from "node:fs";
import { fileURLToPath } from "node:url";

// Text between "## <version>" and the next "## " heading, or undefined
export function changelogSection(changelog, version) {
  const lines = changelog.split("\n");
  const start = lines.findIndex(l => l === `## ${version}` || l.startsWith(`## ${version} `));
  if (start < 0) return undefined;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join("\n").trim();
}

// The subsection "### Release notes (for AMO ...)" of a section, or undefined
export function amoReleaseNotes(section) {
  const m = section?.match(/^### Release notes \(for AMO[^\n]*\n([\s\S]*?)(?=^### |(?![\s\S]))/m);
  return m?.[1].trim() || undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = (process.argv[2] ?? JSON.parse(fs.readFileSync("package.json", "utf8")).version).replace(/^v/, "");
  const s = changelogSection(fs.readFileSync("CHANGELOG.md", "utf8"), version);
  if (!s) { console.error(`CHANGELOG.md has no section "## ${version}"`); process.exit(1); }
  console.log(s);
}

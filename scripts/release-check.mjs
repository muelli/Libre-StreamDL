// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Refuses a release while placeholders are left in the built Firefox manifest. Run after `pnpm zip`.
// Usage: pnpm release-check

import fs from "node:fs";

const mf = JSON.parse(fs.readFileSync(".output/firefox-mv2/manifest.json", "utf8"));
const problems = [];
const s = JSON.stringify(mf);
if (/PLACEHOLDER|TODO/i.test(s)) problems.push("manifest still contains a PLACEHOLDER/TODO (gecko id, homepage_url): edit wxt.config.ts");
if (!mf.browser_specific_settings?.gecko?.id) problems.push("no gecko id");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
if (/TODO/.test(JSON.stringify([pkg.repository, pkg.bugs, pkg.homepage]))) problems.push("package.json repository/bugs/homepage are TODO");
if (mf.version !== pkg.version) problems.push(`manifest version ${mf.version} != package.json ${pkg.version}`);
if (!fs.readFileSync("CHANGELOG.md", "utf8").includes(`## ${pkg.version}`)) problems.push(`CHANGELOG.md has no "## ${pkg.version}" section`);
if (problems.length) {
  console.error("release-check FAILED:\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log(`release-check ok: ${mf.name} ${mf.version} (${mf.browser_specific_settings.gecko.id})`);

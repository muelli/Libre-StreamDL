// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Stops a release if the built Firefox manifest has placeholders or an undocumented permission, or if a build has the test control API.
// Usage: pnpm release-check (after `pnpm zip`, and `pnpm zip:chrome` / `pnpm zip:firefox-mv3` for the other builds)

import fs from "node:fs";
import path from "node:path";
import { loadAndBuild, validate } from "./amo-metadata.mjs";

const mf = JSON.parse(fs.readFileSync(".output/firefox-mv2/manifest.json", "utf8"));
const problems = [];
const s = JSON.stringify(mf);
if (/PLACEHOLDER|TODO/i.test(s)) problems.push("manifest still contains a PLACEHOLDER/TODO (gecko id, homepage_url): edit wxt.config.ts");
if (!mf.browser_specific_settings?.gecko?.id) problems.push("no gecko id");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
if (/TODO/.test(JSON.stringify([pkg.repository, pkg.bugs, pkg.homepage]))) problems.push("package.json repository/bugs/homepage are TODO");
if (mf.version !== pkg.version) problems.push(`manifest version ${mf.version} != package.json ${pkg.version}`);
if (!fs.readFileSync("CHANGELOG.md", "utf8").includes(`## ${pkg.version}`)) problems.push(`CHANGELOG.md has no "## ${pkg.version}" section`);
// The AMO listing data (store/amo-metadata.json) with the release notes and privacy policy of this version
try { problems.push(...validate(loadAndBuild(pkg.version)).map(p => "AMO metadata: " + p)); }
catch (e) { problems.push("AMO metadata: " + e.message); }
// AMO reviewers read PERMISSIONS.md: a new permission must have its reason there.
const permDoc = fs.readFileSync("PERMISSIONS.md", "utf8");
const mv3 = fs.existsSync(".output/firefox-mv3/manifest.json") ? JSON.parse(fs.readFileSync(".output/firefox-mv3/manifest.json", "utf8")) : undefined;
for (const m of [mf, mv3].filter(Boolean))
  for (const p of [...(m.permissions ?? []), ...(m.host_permissions ?? [])])
    if (!permDoc.includes("| `" + p + "`")) problems.push(`permission ${p} (${m.manifest_version === 3 ? "firefox-mv3" : "firefox-mv2"}) has no row in PERMISSIONS.md`);
if (mv3) {
  if (mv3.version !== pkg.version) problems.push(`firefox-mv3 manifest version ${mv3.version} != package.json ${pkg.version}`);
  if (mv3.browser_specific_settings?.gecko?.id !== mf.browser_specific_settings?.gecko?.id) problems.push("firefox-mv3 has another gecko id than firefox-mv2");
}
// Only test builds (STREAMDL_TEST=1: build-chrome.sh, tests/test_firefox.py) may have globalThis.__streamdl.
const TEST_API = /__streamdl\b|__streamdlTest|testbridge|__STREAMDL_TEST__/;
function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}
for (const dir of [".output/firefox-mv2", ".output/firefox-mv3", ".output/chrome-mv3"].filter(d => fs.existsSync(d)))
  for (const f of files(dir).filter(f => /\.(js|html|json)$/.test(f)))
    if (TEST_API.test(fs.readFileSync(f, "utf8")))
      problems.push(`${f} has the test control API (a test build?): build again with pnpm zip / pnpm zip:chrome`);
if (problems.length) {
  console.error("release-check FAILED:\n- " + problems.join("\n- "));
  process.exit(1);
}
console.log(`release-check ok: ${mf.name} ${mf.version} (${mf.browser_specific_settings.gecko.id})`);

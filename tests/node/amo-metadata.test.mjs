// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests of the AMO metadata build and check. No network. Run: node --test tests/node/

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildMetadata, validate } from "../../scripts/amo-metadata.mjs";
import { changelogSection, amoReleaseNotes } from "../../scripts/changelog-section.mjs";

const source = () => JSON.parse(fs.readFileSync("store/amo-metadata.json", "utf8"));
const CHANGELOG = `# Changelog\n\n## 0.2.0 (unreleased)\n\nNew things.\n\n### Release notes (for AMO "Release notes")\n\nShort notes.\n\n### Added\n- a\n\n## 0.1.0\n\nOld.\n`;
const build = (over = {}) => buildMetadata({ source: source(), changelog: CHANGELOG, privacy: "Privacy text\n", version: "0.2.0", ...over });

test("changelog section of a version", () => {
  assert.match(changelogSection(CHANGELOG, "0.2.0"), /^New things\./);
  assert.ok(!changelogSection(CHANGELOG, "0.2.0").includes("Old."));
  assert.equal(changelogSection(CHANGELOG, "0.1.0"), "Old.");
  assert.equal(changelogSection(CHANGELOG, "0.3.0"), undefined);
  assert.equal(changelogSection(CHANGELOG, "0.2"), undefined);
  assert.equal(amoReleaseNotes(changelogSection(CHANGELOG, "0.2.0")), "Short notes.");
  assert.equal(amoReleaseNotes(changelogSection(CHANGELOG, "0.1.0")), undefined);
});

test("built metadata has release notes and privacy policy, and is valid", () => {
  const m = build();
  assert.equal(m.version.release_notes["en-US"], "Short notes.");
  assert.equal(m.privacy_policy["en-US"], "Privacy text");
  assert.deepEqual(validate(m), []);
});

test("build fails without a changelog section or release notes", () => {
  assert.throws(() => build({ version: "9.9.9" }), /no section/);
  assert.throws(() => build({ changelog: "## 0.2.0\n\nx\n" }), /Release notes/);
});

test("the real metadata file and the real CHANGELOG pass", () => {
  const v = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
  const m = buildMetadata({ source: source(), changelog: fs.readFileSync("CHANGELOG.md", "utf8"), privacy: fs.readFileSync("PRIVACY.md", "utf8"), version: v });
  assert.deepEqual(validate(m), []);
});

test("check finds missing fields and too long text", () => {
  const long = (f, n) => { const m = build(); m[f]["en-US"] = "x".repeat(n); return validate(m); };
  assert.match(long("name", 51).join(), /name\.en-US has 51/);
  assert.deepEqual(long("name", 50), []);
  assert.match(long("summary", 251).join(), /summary\.en-US has 251/);
  assert.deepEqual(long("summary", 250), []);
  let m = build(); delete m.summary.de;
  assert.match(validate(m).join(), /summary\.de is missing/);
  m = build(); delete m.description["en-US"];
  assert.match(validate(m).join(), /description\.en-US is missing/);
  m = build(); m.categories.firefox = [];
  assert.match(validate(m).join(), /categories/);
  m = build(); m.requires_payment = true;
  assert.match(validate(m).join(), /requires_payment/);
  m = build(); delete m.version.custom_license;
  assert.match(validate(m).join(), /license/);
  m = build(); m.version.approval_notes = "";
  assert.match(validate(m).join(), /approval_notes/);
  m = build(); m.homepage.de = "http://x";
  assert.match(validate(m).join(), /https URL/);
  m = build(); m.tags.push("download");
  assert.match(validate(m).join(), /duplicates/);
  m = build(); m.summary["en-US"] = "TODO";
  assert.match(validate(m).join(), /TODO/);
});

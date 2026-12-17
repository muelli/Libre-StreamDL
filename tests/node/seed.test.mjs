// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
// Tests of the seed derivation, the credential file and the signature. No network. Run: node --test tests/node/

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import * as sc from "../../scripts/lib/seedcrypto.mjs";

const SEED = "test-seed-0123456789-0123456789-0123456789-abcdefg";
const OTHER = "other-seed-0123456789-0123456789-0123456789-abcde";
const ISSUER = "user:12345:678", SECRET = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

test("fixed test vectors", () => {
  assert.equal(sc.deriveKey(SEED, sc.LABEL_AMO).toString("hex"), "0135d6f0e9b5eefa9db34f1a9b6061f4b4d9ee0eacf23bdfa13bd1bb1a0507a3");
  assert.equal(sc.deriveKey(SEED, sc.LABEL_SIGN).toString("hex"), "da1ba7cbfa945598ebd52e07faedff3264383c71623e86cb2d5d300761a2afea");
  const { publicKey } = sc.signingKeys(SEED);
  assert.equal(sc.fingerprint(publicKey), "8b6c 1643 cad1 afbd 8c13 31e3 a140 0193 50c7 b365 d916 a4e9 308a ea2e 04d8 a209");
  assert.equal(sc.sign(SEED, Buffer.from("hello")).toString("hex"),
    "87f16d6be00534f0c61163718180e19f5a8d50add2d635aaf3e56548e476a5b1f044342e813dbd8df08b7b391d2c96483baddc83a00d21687c9f23d09305b404");
});

test("HKDF output equals an independent implementation (RFC 5869 with node:crypto HMAC)", () => {
  const salt = Buffer.from("segmentum-release-seed-v1");
  const prk = crypto.createHmac("sha256", salt).update(SEED).digest();
  const okm = crypto.createHmac("sha256", prk).update(Buffer.concat([Buffer.from(sc.LABEL_AMO), Buffer.from([1])])).digest();
  assert.deepEqual(sc.deriveKey(SEED, sc.LABEL_AMO), okm);
});

test("same seed, same keys and same signature; other seed, other keys", () => {
  assert.deepEqual(sc.deriveKey(SEED, sc.LABEL_SIGN), sc.deriveKey(SEED, sc.LABEL_SIGN));
  assert.deepEqual(sc.sign(SEED, Buffer.from("x")), sc.sign(SEED, Buffer.from("x")));
  assert.notDeepEqual(sc.deriveKey(SEED, sc.LABEL_SIGN), sc.deriveKey(OTHER, sc.LABEL_SIGN));
});

test("domain separation: the labels give different keys", () => {
  assert.notDeepEqual(sc.deriveKey(SEED, sc.LABEL_AMO), sc.deriveKey(SEED, sc.LABEL_SIGN));
});

test("short seed and seed with white space are refused", () => {
  assert.throws(() => sc.deriveKey("a".repeat(42), sc.LABEL_AMO), /at least 43/);
  assert.throws(() => sc.deriveKey(SEED + " x", sc.LABEL_AMO), /white space/);
  assert.doesNotThrow(() => sc.deriveKey("a".repeat(43), sc.LABEL_AMO));
});

test("signature: valid, and invalid after a change of data or signature", () => {
  const { publicKey } = sc.signingKeys(SEED);
  const data = Buffer.from("abc  file.zip\n"), sig = sc.sign(SEED, data);
  assert.equal(sig.length, 64);
  assert.ok(sc.verify(publicKey, data, sig));
  assert.ok(!sc.verify(publicKey, Buffer.from("abd  file.zip\n"), sig));
  const bad = Buffer.from(sig); bad[0] ^= 1;
  assert.ok(!sc.verify(publicKey, data, bad));
  assert.ok(!sc.verify(sc.signingKeys(OTHER).publicKey, data, sig));
});

test("credentials: round trip, random nonce", () => {
  const a = sc.encryptCredentials(SEED, ISSUER, SECRET), b = sc.encryptCredentials(SEED, ISSUER, SECRET);
  assert.notEqual(a, b);
  assert.deepEqual(sc.decryptCredentials(SEED, a), { issuer: ISSUER, secret: SECRET });
  assert.ok(!a.includes(ISSUER) && !a.includes(SECRET));
});

test("credentials: fixed nonce gives a fixed file (format check)", () => {
  const text = sc.encryptCredentials(SEED, ISSUER, SECRET, Buffer.alloc(12, 7));
  assert.equal(JSON.parse(text).format, 1);
  assert.equal(text, sc.encryptCredentials(SEED, ISSUER, SECRET, Buffer.alloc(12, 7)));
  assert.deepEqual(sc.decryptCredentials(SEED, text), { issuer: ISSUER, secret: SECRET });
});

test("credentials: wrong seed fails with a plain message", () => {
  assert.throws(() => sc.decryptCredentials(OTHER, sc.encryptCredentials(SEED, ISSUER, SECRET)), /wrong seed, or the file was changed/);
});

test("credentials: tampering is detected", () => {
  const f = JSON.parse(sc.encryptCredentials(SEED, ISSUER, SECRET));
  for (const field of ["ciphertext", "tag", "nonce"]) {
    const g = { ...f }, buf = Buffer.from(g[field], "base64");
    buf[0] ^= 1; g[field] = buf.toString("base64");
    assert.throws(() => sc.decryptCredentials(SEED, JSON.stringify(g)), /cannot decrypt/, field);
  }
  assert.throws(() => sc.decryptCredentials(SEED, JSON.stringify({ ...f, format: 2 })), /unknown format/);
  assert.throws(() => sc.decryptCredentials(SEED, JSON.stringify({ ...f, label: "x" })), /unknown format/);
  assert.throws(() => sc.decryptCredentials(SEED, "{"), /not valid JSON/);
});

test("credentials: the label is bound as AAD (the AMO key cannot open another purpose and the reverse)", () => {
  // same key bytes, other AAD: must fail
  const f = JSON.parse(sc.encryptCredentials(SEED, ISSUER, SECRET));
  const d = crypto.createDecipheriv("aes-256-gcm", sc.deriveKey(SEED, sc.LABEL_AMO), Buffer.from(f.nonce, "base64"));
  d.setAAD(Buffer.from("other-label"));
  d.setAuthTag(Buffer.from(f.tag, "base64"));
  assert.throws(() => { d.update(Buffer.from(f.ciphertext, "base64")); d.final(); });
  // signing key cannot decrypt
  const d2 = crypto.createDecipheriv("aes-256-gcm", sc.deriveKey(SEED, sc.LABEL_SIGN), Buffer.from(f.nonce, "base64"));
  d2.setAAD(Buffer.from(`${sc.LABEL_AMO}|format=1`));
  d2.setAuthTag(Buffer.from(f.tag, "base64"));
  assert.throws(() => { d2.update(Buffer.from(f.ciphertext, "base64")); d2.final(); });
});

test("credentials with white space are refused", () => {
  assert.throws(() => sc.encryptCredentials(SEED, "a b", SECRET), /white space/);
  assert.throws(() => sc.encryptCredentials(SEED, ISSUER, "x\nWEB_EXT_API_KEY=y"), /white space/);
});

// The command line: a copy of the scripts in a temporary directory, so the real files stay untouched
test("seed.mjs: pubkey, check, sign, verify, amo-encrypt, amo-decrypt; no secret in any output", () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "segmentum-seed-"));
  try {
    for (const d of ["scripts/lib", "docs", "store"]) fs.mkdirSync(path.join(tmp, d), { recursive: true });
    for (const f of ["scripts/seed.mjs", "scripts/lib/seedcrypto.mjs"]) fs.copyFileSync(path.join(here, "../..", f), path.join(tmp, f));
    const run = (args, env = {}, input = "") => spawnSync(process.execPath, [path.join(tmp, "scripts/seed.mjs"), ...args],
      { env: { PATH: process.env.PATH, ...env }, input, encoding: "utf8" });
    const all = r => r.stdout + r.stderr;
    const E = { SEGMENTUM_SEED: SEED };

    let r = run(["check"], E);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /release-signing\.pub\.pem is missing/);
    r = run(["check"], {});
    assert.match(r.stderr, /SEGMENTUM_SEED is not set/);
    r = run(["check"], { SEGMENTUM_SEED: "short" });
    assert.match(r.stderr, /at least 43/);

    r = run(["pubkey"], {}, SEED + "\n"); // seed from stdin
    assert.equal(r.status, 0);
    assert.match(r.stdout, /BEGIN PUBLIC KEY/);
    fs.writeFileSync(path.join(tmp, "docs/release-signing.pub.pem"), r.stdout);
    assert.equal(run(["check"], E).status, 0);
    r = run(["check"], { SEGMENTUM_SEED: OTHER });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not the key in docs\/release-signing\.pub\.pem/);

    const file = path.join(tmp, "SHA256SUMS");
    fs.writeFileSync(file, "abc  a.zip\n");
    assert.equal(run(["sign", file], E).status, 0);
    assert.equal(run(["verify", file, file + ".sig"]).status, 0);
    fs.writeFileSync(file, "abd  a.zip\n");
    assert.match(run(["verify", file, file + ".sig"]).stderr, /BAD signature/);

    // missing encrypted file
    const ghenv = path.join(tmp, "ghenv");
    fs.writeFileSync(ghenv, "");
    r = run(["amo-decrypt"], { ...E, GITHUB_ENV: ghenv });
    assert.match(r.stderr, /amo-credentials\.enc is missing/);
    r = run(["amo-encrypt"], { ...E, AMO_JWT_ISSUER: ISSUER, AMO_JWT_SECRET: SECRET });
    assert.equal(r.status, 0);
    assert.ok(!all(r).includes(SECRET));
    r = run(["amo-decrypt"], { ...E, GITHUB_ENV: ghenv });
    assert.equal(r.status, 0);
    assert.match(r.stdout, new RegExp(`^::add-mask::${ISSUER}\n::add-mask::${SECRET}\n$`));
    assert.ok(!r.stderr.includes(SECRET) && !r.stderr.includes(SEED));
    assert.equal(fs.readFileSync(ghenv, "utf8"), `WEB_EXT_API_KEY=${ISSUER}\nWEB_EXT_API_SECRET=${SECRET}\n`);
    // wrong seed
    r = run(["amo-decrypt"], { SEGMENTUM_SEED: OTHER, GITHUB_ENV: ghenv });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /wrong seed, or the file was changed/);
    // credentials from stdin after the seed
    r = run(["amo-encrypt"], {}, `${SEED}\n${ISSUER}\n${SECRET}\n`);
    assert.equal(r.status, 0);
    assert.ok(!fs.readFileSync(path.join(tmp, "store/amo-credentials.enc"), "utf8").includes(SECRET));
    // new
    r = run(["new"]);
    assert.match(r.stdout.trim(), /^[A-Za-z0-9_-]{86}$/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

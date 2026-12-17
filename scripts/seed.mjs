#!/usr/bin/env node
// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The one release secret SEGMENTUM_SEED and what is derived from it. See docs/RELEASING.md and docs/SIGNING.md.
//   new           print a new random seed
//   pubkey        print the public signing key (PEM) and its fingerprint
//   check         stop unless the derived public key equals docs/release-signing.pub.pem
//   sign FILE     write FILE.sig (Ed25519 signature)
//   verify FILE SIG [PUBKEY.pem]   check a signature with the committed public key (needs no seed)
//   amo-encrypt   write store/amo-credentials.enc
//   amo-decrypt   add WEB_EXT_API_KEY and WEB_EXT_API_SECRET to $GITHUB_ENV (for CI)
// The seed comes from the environment variable SEGMENTUM_SEED or from the first line of stdin, never from arguments.
// For amo-encrypt the issuer and the secret come from AMO_JWT_ISSUER and AMO_JWT_SECRET or from the next stdin lines.
// Nothing secret is printed.

import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as sc from "./lib/seedcrypto.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUB = path.join(root, "docs/release-signing.pub.pem");
const ENC = path.join(root, "store/amo-credentials.enc");
const fail = msg => { console.error("seed.mjs: " + msg); process.exit(1); };

// Lines of stdin (when it is not a terminal), read once
let stdinLines;
function stdin() {
  if (!stdinLines) stdinLines = process.stdin.isTTY ? [] : fs.readFileSync(0, "utf8").split(/\r?\n/);
  return stdinLines;
}
function readSeed() {
  const seed = (process.env.SEGMENTUM_SEED ?? "") !== "" ? process.env.SEGMENTUM_SEED : stdin().shift();
  if (!seed) fail("the secret SEGMENTUM_SEED is not set (environment variable or first line of stdin)");
  try { sc.checkSeed(seed.trim()); } catch (e) { fail(e.message); }
  return seed.trim();
}
const readOther = name => (process.env[name] ?? "") !== "" ? process.env[name] : stdin().shift();

const [cmd, ...args] = process.argv.slice(2);
switch (cmd) {
  case "new": {
    console.log(crypto.randomBytes(64).toString("base64url"));
    console.error("This is your new SEGMENTUM_SEED. Store it in a password manager and as the GitHub secret SEGMENTUM_SEED. Do not commit it.\n" +
      "Next: print the public key with the pubkey command and commit it to docs/release-signing.pub.pem.");
    break;
  }
  case "pubkey": {
    const { publicKey } = sc.signingKeys(readSeed());
    process.stdout.write(sc.publicKeyPem(publicKey));
    console.error("fingerprint (SHA-256 of the DER public key): " + sc.fingerprint(publicKey));
    break;
  }
  case "check": {
    const { publicKey } = sc.signingKeys(readSeed());
    if (!fs.existsSync(PUB)) fail("docs/release-signing.pub.pem is missing: run `node scripts/seed.mjs pubkey > docs/release-signing.pub.pem` and commit it");
    if (sc.publicKeyPem(publicKey) !== fs.readFileSync(PUB, "utf8"))
      fail("the public key of the seed in the secret SEGMENTUM_SEED is not the key in docs/release-signing.pub.pem: wrong seed, or the committed key is old");
    console.error("seed matches the committed public key; fingerprint " + sc.fingerprint(publicKey));
    break;
  }
  case "sign": {
    if (!args[0]) fail("usage: sign FILE");
    const sig = sc.sign(readSeed(), fs.readFileSync(args[0]));
    fs.writeFileSync(args[0] + ".sig", sig);
    console.error(`wrote ${args[0]}.sig (${sig.length} bytes)`);
    break;
  }
  case "verify": {
    if (args.length < 2) fail("usage: verify FILE SIGNATURE [PUBLIC-KEY.pem]");
    const pub = crypto.createPublicKey(fs.readFileSync(args[2] ?? PUB));
    if (!sc.verify(pub, fs.readFileSync(args[0]), fs.readFileSync(args[1]))) fail("BAD signature");
    console.log("signature ok; key fingerprint " + sc.fingerprint(pub));
    break;
  }
  case "amo-encrypt": {
    const seed = readSeed();
    const issuer = readOther("AMO_JWT_ISSUER")?.trim(), secret = readOther("AMO_JWT_SECRET")?.trim();
    if (!issuer || !secret) fail("AMO issuer and secret are missing (AMO_JWT_ISSUER and AMO_JWT_SECRET, or stdin lines after the seed)");
    let text;
    try { text = sc.encryptCredentials(seed, issuer, secret); } catch (e) { fail(e.message); }
    fs.writeFileSync(ENC, text);
    console.error("wrote store/amo-credentials.enc: commit it");
    break;
  }
  case "amo-decrypt": {
    const out = process.env.GITHUB_ENV;
    if (!out) fail("GITHUB_ENV is not set: this command is for CI");
    if (!fs.existsSync(ENC)) fail("store/amo-credentials.enc is missing: run the amo-encrypt command and commit the file");
    let c;
    try { c = sc.decryptCredentials(readSeed(), fs.readFileSync(ENC, "utf8")); } catch (e) { fail(e.message); }
    // mask first, then hand over; the values never reach the log
    console.log(`::add-mask::${c.issuer}`);
    console.log(`::add-mask::${c.secret}`);
    fs.appendFileSync(out, `WEB_EXT_API_KEY=${c.issuer}\nWEB_EXT_API_SECRET=${c.secret}\n`);
    console.error("AMO credentials are ready in the job environment");
    break;
  }
  default:
    fail("usage: seed.mjs new | pubkey | check | sign FILE | verify FILE SIG [PUBKEY] | amo-encrypt | amo-decrypt");
}

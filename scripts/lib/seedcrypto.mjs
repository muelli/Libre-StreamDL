// Copyright (C) 2026 Tobias Mueller
// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Key derivation from the one release seed (SEGMENTUM_SEED), with node:crypto only.
// HKDF-SHA256 with a fixed salt and one info label for each purpose gives independent keys:
//   - an AES-256-GCM key for the committed file store/amo-credentials.enc
//   - an Ed25519 key that signs SHA256SUMS of a release
// This module never prints and never reads files or the environment.

import crypto from "node:crypto";

export const MIN_SEED_CHARS = 43; // 43 base64url characters hold 256 bits
const SALT = Buffer.from("segmentum-release-seed-v1", "utf8");
export const LABEL_AMO = "segmentum/amo-credentials/aes-256-gcm/v1";
export const LABEL_SIGN = "segmentum/release-signing/ed25519/v1";
const FORMAT_VERSION = 1;
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

export function checkSeed(seed) {
  if (typeof seed !== "string" || seed.length < MIN_SEED_CHARS)
    throw new Error(`the seed must be a string of at least ${MIN_SEED_CHARS} characters (256 bits); make one with: node scripts/seed.mjs new`);
  if (/\s/.test(seed)) throw new Error("the seed must not contain white space");
}

export function deriveKey(seed, label, length = 32) {
  checkSeed(seed);
  return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(seed, "utf8"), SALT, Buffer.from(label, "utf8"), length));
}

export function signingKeys(seed) {
  const raw = deriveKey(seed, LABEL_SIGN);
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" });
  return { privateKey, publicKey: crypto.createPublicKey(privateKey) };
}

export function publicKeyPem(publicKey) {
  return publicKey.export({ type: "spki", format: "pem" });
}

// SHA-256 of the DER encoded public key, in hex, in groups of four characters
export function fingerprint(publicKey) {
  const h = crypto.createHash("sha256").update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  return h.match(/.{4}/g).join(" ");
}

// Ed25519 is deterministic: the same seed and data always give the same signature.
export function sign(seed, data) {
  return crypto.sign(null, data, signingKeys(seed).privateKey);
}

export function verify(publicKey, data, signature) {
  return crypto.verify(null, data, publicKey, signature);
}

const aad = () => Buffer.from(`${LABEL_AMO}|format=${FORMAT_VERSION}`, "utf8");

// Result: JSON text of the file store/amo-credentials.enc
export function encryptCredentials(seed, issuer, secret, nonce = crypto.randomBytes(12)) {
  for (const [n, v] of [["issuer", issuer], ["secret", secret]])
    if (typeof v !== "string" || !/^[\x21-\x7e]+$/.test(v)) throw new Error(`AMO ${n} is empty or has white space or non-ASCII characters`);
  const c = crypto.createCipheriv("aes-256-gcm", deriveKey(seed, LABEL_AMO), nonce);
  c.setAAD(aad());
  const ct = Buffer.concat([c.update(JSON.stringify({ issuer, secret }), "utf8"), c.final()]);
  return JSON.stringify({
    format: FORMAT_VERSION, cipher: "AES-256-GCM", kdf: "HKDF-SHA256", label: LABEL_AMO,
    nonce: nonce.toString("base64"), ciphertext: ct.toString("base64"), tag: c.getAuthTag().toString("base64"),
  }, null, 2) + "\n";
}

// Throws with a plain message when the seed is wrong or the file was changed
export function decryptCredentials(seed, fileText) {
  let f;
  try { f = JSON.parse(fileText); } catch { throw new Error("store/amo-credentials.enc is not valid JSON"); }
  if (f?.format !== FORMAT_VERSION || f.cipher !== "AES-256-GCM" || f.label !== LABEL_AMO)
    throw new Error("store/amo-credentials.enc has an unknown format");
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", deriveKey(seed, LABEL_AMO), Buffer.from(f.nonce, "base64"));
    d.setAAD(aad());
    d.setAuthTag(Buffer.from(f.tag, "base64"));
    const text = Buffer.concat([d.update(Buffer.from(f.ciphertext, "base64")), d.final()]).toString("utf8");
    const { issuer, secret } = JSON.parse(text);
    if (typeof issuer !== "string" || typeof secret !== "string" || !/^[\x21-\x7e]+$/.test(issuer + secret)) throw new Error("bad content");
    return { issuer, secret };
  } catch {
    throw new Error("cannot decrypt store/amo-credentials.enc: wrong seed, or the file was changed");
  }
}

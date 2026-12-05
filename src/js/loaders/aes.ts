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

// AES-128-CBC decryption for HLS segments (EXT-X-KEY METHOD=AES-128). It streams without an allocation for each chunk.
// WebCrypto decrypts only full messages and returns a new buffer each time.
// On Firefox, garbage collection was too slow for that, and memory increased during the download.
// Thus this file has table-driven AES (FIPS-197, equivalent inverse cipher) that writes into one buffer.

const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);
/** Inverse round tables (InvSubBytes + InvMixColumns per byte position). */
const TD = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];

(function tables() {
  // Log and antilog tables of GF(2^8) with generator 3.
  const exp = new Uint8Array(256), log = new Uint8Array(256);
  for (let i = 0, x = 1; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x ^= (x << 1) ^ ((x & 0x80) ? 0x11b : 0);
    x &= 0xff;
  }
  const mul = (a: number, b: number) => (a && b) ? exp[(log[a] + log[b]) % 255] : 0;
  for (let i = 0; i < 256; i++) {
    const inv = i ? exp[(255 - log[i]) % 255] : 0;
    let s = inv;
    for (let k = 1; k <= 4; k++)
      s ^= ((inv << k) | (inv >> (8 - k))) & 0xff;
    s ^= 0x63;
    SBOX[i] = s;
    INV_SBOX[s] = i;
  }
  for (let i = 0; i < 256; i++) {
    const s = INV_SBOX[i];
    const w = (mul(s, 14) << 24) | (mul(s, 9) << 16) | (mul(s, 13) << 8) | mul(s, 11);
    TD[0][i] = w >>> 0;
    TD[1][i] = ((w >>> 8) | (w << 24)) >>> 0;
    TD[2][i] = ((w >>> 16) | (w << 16)) >>> 0;
    TD[3][i] = ((w >>> 24) | (w << 8)) >>> 0;
  }
})();

/** InvMixColumns of a round-key word (equivalent inverse cipher). */
function invMix(w: number): number {
  return TD[0][SBOX[w >>> 24]] ^ TD[1][SBOX[(w >>> 16) & 255]] ^ TD[2][SBOX[(w >>> 8) & 255]] ^ TD[3][SBOX[w & 255]];
}

function decryptionKey(key: Uint8Array): Uint32Array {
  const w = new Uint32Array(44);
  for (let i = 0; i < 4; i++)
    w[i] = (key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3];
  let rcon = 1;
  for (let i = 4; i < 44; i++) {
    let t = w[i - 1];
    if (i % 4 === 0) {
      t = (SBOX[(t >>> 16) & 255] << 24) | (SBOX[(t >>> 8) & 255] << 16) | (SBOX[t & 255] << 8) | SBOX[t >>> 24];
      t ^= rcon << 24;
      rcon = ((rcon << 1) ^ ((rcon & 0x80) ? 0x11b : 0)) & 0xff;
    }
    w[i] = w[i - 4] ^ t;
  }
  // Round keys in reverse order. The inner keys go through InvMixColumns.
  const d = new Uint32Array(44);
  for (let r = 0; r <= 10; r++)
    for (let c = 0; c < 4; c++) {
      const v = w[4 * (10 - r) + c];
      d[4 * r + c] = (r === 0 || r === 10) ? v : invMix(v);
    }
  return d;
}

/**
 * Streaming AES-128-CBC decryption. final() removes the PKCS#7 padding.
 * update() returns a view of an internal buffer. The view is valid until the next call.
 * The last plaintext block stays back until final().
 */
export class Aes128CbcDecryptor {
  private k: Uint32Array;
  private prev: Uint32Array;
  private carry = new Uint8Array(16);
  private carryLen = 0;
  private held = new Uint8Array(16);
  private hasHeld = false;
  private out = new Uint8Array(0);
  private block = new Uint8Array(16);

  constructor(key: Uint8Array, iv: Uint8Array) {
    if (key.length !== 16 || iv.length !== 16)
      throw new Error("AES-128: key and IV must be 16 bytes");
    this.k = decryptionKey(key);
    this.prev = new Uint32Array(4);
    for (let i = 0; i < 4; i++)
      this.prev[i] = ((iv[4 * i] << 24) | (iv[4 * i + 1] << 16) | (iv[4 * i + 2] << 8) | iv[4 * i + 3]) >>> 0;
  }

  /** Decrypts the 16 bytes at src[at] into dst[to] (CBC: XOR with the previous ciphertext block). */
  private decryptBlock(src: Uint8Array, at: number, dst: Uint8Array, to: number) {
    const k = this.k, t0 = TD[0], t1 = TD[1], t2 = TD[2], t3 = TD[3];
    const c0 = ((src[at] << 24) | (src[at + 1] << 16) | (src[at + 2] << 8) | src[at + 3]) >>> 0;
    const c1 = ((src[at + 4] << 24) | (src[at + 5] << 16) | (src[at + 6] << 8) | src[at + 7]) >>> 0;
    const c2 = ((src[at + 8] << 24) | (src[at + 9] << 16) | (src[at + 10] << 8) | src[at + 11]) >>> 0;
    const c3 = ((src[at + 12] << 24) | (src[at + 13] << 16) | (src[at + 14] << 8) | src[at + 15]) >>> 0;
    let a = c0 ^ k[0], b = c1 ^ k[1], c = c2 ^ k[2], d = c3 ^ k[3];
    let ki = 4;
    for (let r = 1; r < 10; r++) {
      const a2 = t0[a >>> 24] ^ t1[(d >>> 16) & 255] ^ t2[(c >>> 8) & 255] ^ t3[b & 255] ^ k[ki];
      const b2 = t0[b >>> 24] ^ t1[(a >>> 16) & 255] ^ t2[(d >>> 8) & 255] ^ t3[c & 255] ^ k[ki + 1];
      const c2_ = t0[c >>> 24] ^ t1[(b >>> 16) & 255] ^ t2[(a >>> 8) & 255] ^ t3[d & 255] ^ k[ki + 2];
      const d2 = t0[d >>> 24] ^ t1[(c >>> 16) & 255] ^ t2[(b >>> 8) & 255] ^ t3[a & 255] ^ k[ki + 3];
      a = a2; b = b2; c = c2_; d = d2;
      ki += 4;
    }
    const s = INV_SBOX, p = this.prev;
    const o0 = ((s[a >>> 24] << 24) | (s[(d >>> 16) & 255] << 16) | (s[(c >>> 8) & 255] << 8) | s[b & 255]) ^ k[ki] ^ p[0];
    const o1 = ((s[b >>> 24] << 24) | (s[(a >>> 16) & 255] << 16) | (s[(d >>> 8) & 255] << 8) | s[c & 255]) ^ k[ki + 1] ^ p[1];
    const o2 = ((s[c >>> 24] << 24) | (s[(b >>> 16) & 255] << 16) | (s[(a >>> 8) & 255] << 8) | s[d & 255]) ^ k[ki + 2] ^ p[2];
    const o3 = ((s[d >>> 24] << 24) | (s[(c >>> 16) & 255] << 16) | (s[(b >>> 8) & 255] << 8) | s[a & 255]) ^ k[ki + 3] ^ p[3];
    p[0] = c0; p[1] = c1; p[2] = c2; p[3] = c3;
    dst[to] = o0 >>> 24; dst[to + 1] = o0 >>> 16; dst[to + 2] = o0 >>> 8; dst[to + 3] = o0;
    dst[to + 4] = o1 >>> 24; dst[to + 5] = o1 >>> 16; dst[to + 6] = o1 >>> 8; dst[to + 7] = o1;
    dst[to + 8] = o2 >>> 24; dst[to + 9] = o2 >>> 16; dst[to + 10] = o2 >>> 8; dst[to + 11] = o2;
    dst[to + 12] = o3 >>> 24; dst[to + 13] = o3 >>> 16; dst[to + 14] = o3 >>> 8; dst[to + 15] = o3;
  }

  update(data: Uint8Array): Uint8Array {
    const blocks = Math.floor((this.carryLen + data.length) / 16);
    if (blocks === 0) {
      this.carry.set(data, this.carryLen);
      this.carryLen += data.length;
      return this.out.subarray(0, 0);
    }
    const need = (blocks + 1) * 16;
    if (this.out.length < need)
      this.out = new Uint8Array(Math.max(need, 64 * 1024));
    const out = this.out;
    let n = 0;
    if (this.hasHeld) {
      out.set(this.held, 0);
      n = 16;
    }
    let pos = 0;
    if (this.carryLen > 0) {
      const take = 16 - this.carryLen;
      this.block.set(this.carry.subarray(0, this.carryLen), 0);
      this.block.set(data.subarray(0, take), this.carryLen);
      this.decryptBlock(this.block, 0, out, n);
      n += 16;
      pos = take;
      this.carryLen = 0;
    }
    for (; pos + 16 <= data.length; pos += 16, n += 16)
      this.decryptBlock(data, pos, out, n);
    this.carry.set(data.subarray(pos), 0);
    this.carryLen = data.length - pos;
    // Keep the last block, because it can contain the padding.
    this.held.set(out.subarray(n - 16, n), 0);
    this.hasHeld = true;
    return out.subarray(0, n - 16);
  }

  /** The last block without its PKCS#7 padding. If the padding is not valid, the block stays complete. */
  final(): Uint8Array {
    if (this.carryLen !== 0)
      throw new Error("AES-128: segment length is not a multiple of 16");
    if (!this.hasHeld)
      return new Uint8Array(0);
    this.hasHeld = false;
    const pad = this.held[15];
    if (pad >= 1 && pad <= 16 && this.held.subarray(16 - pad).every(x => x === pad))
      return this.held.subarray(0, 16 - pad);
    return this.held;
  }
}

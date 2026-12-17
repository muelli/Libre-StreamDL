# Release signatures

Each GitHub Release has the files `SHA256SUMS` and `SHA256SUMS.sig`. `SHA256SUMS` lists the hash of every zip.
`SHA256SUMS.sig` is an Ed25519 signature of `SHA256SUMS`. The public key is in
[release-signing.pub.pem](release-signing.pub.pem).

Public key fingerprint (SHA-256 of the DER public key):

`1d05 b7d7 ba51 c960 4aa7 2b34 16b4 bf45 c490 00ad ce62 0db1 f260 5cd2 08f3 7680`

Compare it with the output of `node scripts/seed.mjs verify`.

## Check a download

1. Download the zip, `SHA256SUMS` and `SHA256SUMS.sig` from the release.
2. Check the hashes: `sha256sum -c SHA256SUMS --ignore-missing`
3. Check the signature with OpenSSL 3:

```
openssl pkeyutl -verify -rawin -pubin -inkey docs/release-signing.pub.pem -in SHA256SUMS -sigfile SHA256SUMS.sig
```

OpenSSL prints `Signature Verified Successfully`. Or with Node.js 22 (no seed needed):

```
node scripts/seed.mjs verify SHA256SUMS SHA256SUMS.sig docs/release-signing.pub.pem
```

Get the public key from a copy of the repository that you trust. A key that comes from the same place as the
download proves nothing.

## How the key is made

The signing key is not stored anywhere. The release job derives it from the secret `SEGMENTUM_SEED` with
HKDF-SHA256 (fixed salt, label `segmentum/release-signing/ed25519/v1`). The same seed always gives the same key.
The job first checks that the derived public key is the committed one, and stops if it is not.
The same seed also gives the key for `store/amo-credentials.enc`, with another label, so the two keys are independent.

## Threat model

- `store/amo-credentials.enc` is public. Its only protection is the strength of the seed: 256 bits or more
  from `node scripts/seed.mjs new`. Never choose a seed yourself.
- Anyone who has the seed can sign releases and read the AMO key. Keep it in a password manager and as the one
  GitHub secret. The secret is in the environment `amo`; limit that environment to tags `v*`.
- The workflow runs the seed only for tags, never for pull requests. Whoever can push a tag or change the workflow on
  the default branch can use the secret. Protect the branch and the tags.
- If the seed leaks: make a new seed, commit the new public key, encrypt the AMO credentials again, and create a new AMO
  API key at addons.mozilla.org (delete the old one there). The old ciphertext stays in the git history, so the old
  AMO key must stop working. Tell users the new fingerprint.
- To rotate without a leak: new seed, `pubkey`, `amo-encrypt`, commit both files, change the secret.

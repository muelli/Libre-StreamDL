# Releasing

A release is a git tag `v<version>`. The workflow `.github/workflows/release.yml` builds, checks, signs and publishes.
You set it up once, and then make a release with three commands.

## What the workflow does

1. `build`: the tag must equal the version in `package.json`. Type check, node tests, Firefox MV2, Chromium and
   Firefox MV3 zips, `pnpm release-check` (also checks the AMO listing data), `web-ext lint`, a reproducible-build
   check for both Firefox builds, `SHA256SUMS`, release notes from the matching CHANGELOG section.
2. `sign`: derives the signing key from `SEGMENTUM_SEED`, checks it against `docs/release-signing.pub.pem`, signs
   `SHA256SUMS`.
3. `github-release`: GitHub Release with the Firefox (MV2), Firefox MV3, Chromium and sources zips, `SHA256SUMS`
   and `SHA256SUMS.sig`. The text is the CHANGELOG section of the version.
4. `amo` (only when the repository variable `AMO_PUBLISH` is `true`): decrypts the AMO key from
   `store/amo-credentials.enc`, builds the listing data (`scripts/amo-metadata.mjs`) and runs
   `web-ext sign --channel=listed --amo-metadata ... --upload-source-code ...`.

`sign` and `amo` run only for tags, in the environment `amo`. A pull request never gets the secret.

## One-time setup

1. Make an account at addons.mozilla.org and accept the developer agreement.
2. Create the API key: Developer Hub, "Manage API Keys" (https://addons.mozilla.org/developers/addon/api/key/).
   You get a JWT issuer (`user:...`) and a JWT secret. Mozilla makes them: they cannot be derived from a seed.
3. Make the seed: `node scripts/seed.mjs new`. Keep the output in a password manager. Do not commit it.
4. In GitHub, create the environment `amo` (Settings, Environments). Limit it to tags `v*` (deployment tag rule).
   Add the secret `SEGMENTUM_SEED` to this environment (or as a repository secret).
   Add the repository variable `AMO_PUBLISH` with the value `true` when the workflow shall submit to AMO.
5. Run `scripts/setup-release.sh` in a terminal. It asks for the seed, the AMO issuer and the AMO secret (hidden
   paste), writes `docs/release-signing.pub.pem` and `store/amo-credentials.enc`, checks them, and sets the GitHub secret.

6. Commit `docs/release-signing.pub.pem` and `store/amo-credentials.enc`. Write the fingerprint, which `pubkey` prints,
   into `docs/SIGNING.md`.

## Every release

1. Write the CHANGELOG section `## <version>` with the part `### Release notes (for AMO "Release notes")`.
   Change `version` in `package.json`. Run `pnpm release-check` after `pnpm zip`.
2. Commit, then `git tag v<version>` and `git push github v<version>`.
3. Watch the run. When `amo` is on, the new version goes to the review queue of Mozilla.

## Tag names are used once

This repository has immutable releases. When a release exists, its tag name can never be used again, also after you
delete the release. If a tag run fails after the GitHub Release was made (for example in the `amo` job), fix the cause
and release the next version number. Do not delete the release.

## The first AMO submission

The first submission of a new add-on creates the listing, with the data from `store/amo-metadata.json`
(see `store/AMO.md`). Some things stay manual:

- Upload the screenshots in `store/screenshots/` on the developer hub.
- Check the listing after the first submission. AMO may take the privacy policy and the support URL only from the
  developer hub. Paste `PRIVACY.md` there once if it is missing.
- Firefox for Android: tick it only after the checklist in `docs/ANDROID.md` passed.
- Mozilla reviews every version. The add-on is public after the review.

## Test without a release

`node scripts/amo-metadata.mjs --check` checks the listing data. `pnpm test:node` runs the tests of the seed and
metadata scripts. Both need no network and no secret.

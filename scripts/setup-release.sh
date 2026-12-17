#!/usr/bin/env bash
# One-time release setup: asks for three values, then does every step.
# Run it in a real terminal. Nothing you paste is shown or stored, except in the files and the GitHub secret named below.
set -euo pipefail
cd "$(dirname "$0")/.."
REPO=${REPO:-muelli/segmentum}

ask() { # name, prompt
  local v
  read -rsp "$2" v; echo >&2
  v=$(printf %s "$v" | tr -d '[:space:]')
  [ -n "$v" ] || { echo "Nothing was pasted. Stop." >&2; exit 1; }
  printf -v "$1" %s "$v"
}

echo "Segmentum release setup. You paste three values. Each paste is hidden. Press Enter after each one."
echo
ask SEGMENTUM_SEED "1 of 3. The seed from your password manager (the long text): "
ask AMO_JWT_ISSUER "2 of 3. The NEW AMO JWT issuer (looks like user:12345:67): "
ask AMO_JWT_SECRET "3 of 3. The NEW AMO JWT secret (64 hex characters): "
export SEGMENTUM_SEED AMO_JWT_ISSUER AMO_JWT_SECRET
trap 'unset SEGMENTUM_SEED AMO_JWT_ISSUER AMO_JWT_SECRET' EXIT

echo
echo "Making the public key and the encrypted AMO key file ..."
node scripts/seed.mjs pubkey > docs/release-signing.pub.pem.new
mv docs/release-signing.pub.pem.new docs/release-signing.pub.pem
node scripts/seed.mjs amo-encrypt

echo "Checking that the files match the seed ..."
node scripts/seed.mjs check
tmp=$(mktemp)
GITHUB_ENV=$tmp node scripts/seed.mjs amo-decrypt > /dev/null
grep -q '^WEB_EXT_API_KEY=' "$tmp" && grep -q '^WEB_EXT_API_SECRET=' "$tmp" || { rm -f "$tmp"; echo "Decrypt check failed." >&2; exit 1; }
rm -f "$tmp"

echo "Setting the GitHub secret SEGMENTUM_SEED for the environment amo ..."
printf %s "$SEGMENTUM_SEED" | gh secret set SEGMENTUM_SEED --env amo -R "$REPO"

echo
echo "Done. Tell Claude: setup finished."

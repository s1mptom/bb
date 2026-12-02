#!/usr/bin/env bash
set -euo pipefail
tag="${1:?usage: build-release.sh <upstream-tag> <workdir>}"
work="${2:?usage: build-release.sh <upstream-tag> <workdir>}"
upstream="${BB_UPSTREAM:-https://github.com/get-bb/bb.git}"
pnpm="${PNPM:-pnpm}"
root="$(cd "$(dirname "$0")/.." && pwd)"

rm -rf "$work"
mkdir -p "$work"
base="$(cat "$root/patches/BASE")"
git clone --quiet --depth 1 --branch "$tag" "$upstream" "$work/bb"
if [ "$base" != "$tag" ]; then
  git -C "$work/bb" fetch --quiet --depth 1 origin "refs/tags/$base:refs/tags/$base"
fi
git -C "$work/bb" -c user.name=bb-ha -c user.email=bb-ha@users.noreply.github.com \
  am --quiet -3 "$root"/patches/*.patch

cd "$work/bb"
$pnpm install --frozen-lockfile
$pnpm exec turbo run build --filter=bb-app --output-logs=errors-only

cp -R "$root/smoke" "$work/smoke"
rm -rf "$work/smoke/node_modules"
(cd "$work/smoke" && npm ci --no-fund --no-audit)
node "$work/smoke/ingress-smoke.mjs" "$work/bb/packages/bb-app/dist" >&2

(cd "$work/bb/packages/bb-app" && npm pack --silent --pack-destination "$work" >/dev/null)
ls "$work"/bb-app-*.tgz

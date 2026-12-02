#!/usr/bin/env bash
set -euo pipefail
tag="${1:?usage: make-patches.sh <upstream-tag>}"
root="$(cd "$(dirname "$0")/.." && pwd)"
rm -f "$root"/patches/*.patch
git -C "$root" format-patch --quiet --no-signature "$tag..ha-dev" -o "$root/patches"
echo "$tag" > "$root/patches/BASE"
[ -f "$root/patches/PATCH_REVISION" ] || echo 1 > "$root/patches/PATCH_REVISION"
ls "$root"/patches/*.patch

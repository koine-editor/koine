#!/usr/bin/env bash
# Application version sources must agree. Optional first argument is a release tag.
set -euo pipefail
cd "$(dirname "$0")/.."

pkg=$(node -p 'require("./package.json").version')
lock=$(node -p 'require("./package-lock.json").version')
cargo=$(sed -n 's/^version *= *"\([^"]*\)"/\1/p' src-tauri/Cargo.toml | head -1)
tauri=$(node -p 'require("./src-tauri/tauri.conf.json").version')

echo "package.json:           $pkg"
echo "package-lock.json:      $lock"
echo "src-tauri/Cargo.toml:   $cargo"
echo "src-tauri/tauri.conf:   $tauri"

[ "$pkg" = "$lock" ] || { echo "FAIL: package-lock.json version differs from package.json" >&2; exit 1; }
[ "$pkg" = "$cargo" ] || { echo "FAIL: Cargo.toml version differs from package.json" >&2; exit 1; }
[ "$pkg" = "$tauri" ] || { echo "FAIL: tauri.conf.json version differs from package.json" >&2; exit 1; }

if [ "${1:-}" != "" ]; then
  tag=${1#v}
  [ "$tag" = "$pkg" ] || {
    echo "FAIL: tag $1 does not match source version $pkg" >&2
    exit 1
  }
fi

echo "OK: application versions match: $pkg"

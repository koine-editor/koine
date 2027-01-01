#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

outdir=$(mktemp -d "${TMPDIR:-/tmp}/koine-frontend-tests.XXXXXX")
trap 'rm -rf "$outdir"' EXIT

files=("$@")
if [ "${#files[@]}" -eq 0 ]; then
  mapfile -d '' files < <(printf '%s\0' tests/*.test.ts)
fi

for file in "${files[@]}"; do
  [ -f "$file" ] || { echo "Missing test file: $file" >&2; exit 1; }
  name=$(basename "$file" .test.ts)
  ./node_modules/.bin/esbuild "$file" --bundle --platform=node --format=esm \
    --outfile="$outdir/$name.mjs" >/dev/null
  node "$outdir/$name.mjs"
done
echo "Frontend tests: ok"

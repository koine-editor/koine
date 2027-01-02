#!/usr/bin/env bash
# Koine verification entry point.
#   tools/verify.sh --light   fast checks: source policy, i18n, plugins, typecheck, unit tests, build
#   tools/verify.sh --full    light checks plus Rust tests and browser E2E
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:---light}"
case "$mode" in
  --light|light) mode=light ;;
  --full|full) mode=full ;;
  *) echo "usage: tools/verify.sh [--light|--full]" >&2; exit 2 ;;
esac

plugins_repo="${KOINE_PLUGINS_REPO:-}"
if [ -z "$plugins_repo" ]; then
  for candidate in ../../plugins ../plugins ../../koine-plugins .deps/koine-plugins ../.deps/koine-plugins; do
    if [ -f "$candidate/tools/check-plugins.py" ]; then plugins_repo="$candidate"; break; fi
  done
fi
if [ -z "$plugins_repo" ] || [ ! -f "$plugins_repo/tools/check-plugins.py" ]; then
  echo "verify: koine-plugins checkout not found; set KOINE_PLUGINS_REPO" >&2
  exit 1
fi

extra_roots=("$plugins_repo")
for candidate in ../../themes ../../website ../../koine-themes ../../koine-editor.github.io; do
  [ -d "$candidate" ] && extra_roots+=("$candidate")
done

bash tools/check-version.sh
node tools/audit-source.mjs "${extra_roots[@]}"
node tools/i18n-check.mjs
python3 "$plugins_repo/tools/check-plugins.py"
bash "$plugins_repo/tools/check.sh"
npm run typecheck
bash tools/test-frontend.sh
node tools/test-koine-dev.mjs
npm run build

if [ "$mode" = full ]; then
  if [ -z "${KOINE_VERIFY_NATIVE:-}" ] && command -v podman >/dev/null 2>&1 && podman container exists tauri-dev 2>/dev/null; then
    podman exec -u 1000 -w "$PWD/src-tauri" tauri-dev cargo test
  else
    (cd src-tauri && cargo test)
  fi
  node e2e/run.mjs
fi
echo "verify: ok ($mode)"

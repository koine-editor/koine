#!/usr/bin/env bash
# Open a visible Koine development window (hot reload, repo plugins).
#
# Usage:
#   tools/openwindow.sh                foreground; Ctrl+C closes the window
#   tools/openwindow.sh -d             start detached and return
#   tools/openwindow.sh --stop         stop a window started with -d
#   tools/openwindow.sh --headless     open on Xvfb :99 inside the dev container
#   tools/openwindow.sh --no-build     skip cargo build
#   tools/openwindow.sh -- file...     pass paths/arguments to Koine
#
# Environment overrides:
#   KOINE_CONTAINER=tauri-dev
#   KOINE_DISPLAY=:0
#   KOINE_PORT=5173
#   KOINE_GDK_BACKEND=auto             auto | wayland | x11
#   KOINE_ROOT=<checkout>              defaults to this script's repository
#   KOINE_WINDOW_LOG=/tmp/koine-window.log
set -euo pipefail

CONTAINER="${KOINE_CONTAINER:-tauri-dev}"
DISPLAY_N="${KOINE_DISPLAY:-:0}"
PORT="${KOINE_PORT:-5173}"
UID_N="$(id -u)"
SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="${KOINE_ROOT:-$SCRIPT_ROOT}"
LOGF="${KOINE_WINDOW_LOG:-/tmp/koine-window.log}"
PIDFILE="/tmp/koine-window.pid"
BACKEND="${KOINE_GDK_BACKEND:-auto}"
APP="$ROOT/app"
BIN="$APP/src-tauri/target/debug/koine"
WAYLAND_SOCKET="/run/user/$UID_N/wayland-0"

say() { printf '==> %s\n' "$*"; }
ok() { printf ' ok %s\n' "$*"; }
warn() { printf ' !! %s\n' "$*" >&2; }
die() { printf ' !! %s\n' "$*" >&2; exit 1; }

MODE=fg
HEADLESS=0
BUILD=1
FILES=()
ORIGINAL_PWD="$(pwd)"
while [ "$#" -gt 0 ]; do
  case "$1" in
    -d|--detach) MODE=bg ;;
    --stop) MODE=stop ;;
    --headless) HEADLESS=1; BACKEND=x11 ;;
    --wayland) BACKEND=wayland ;;
    --x11) BACKEND=x11 ;;
    --no-build) BUILD=0 ;;
    -h|--help) sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    --) shift; while [ "$#" -gt 0 ]; do FILES+=("$1"); shift; done; break ;;
    -*) die "unknown option: $1" ;;
    *) FILES+=("$1") ;;
  esac
  shift
done

is_our_pid() {
  [ -n "${1:-}" ] && [ -r "/proc/$1/cmdline" ] && tr '\0' ' ' < "/proc/$1/cmdline" | grep -q 'target/debug/koine'
}

stop_existing() {
  if [ -f "$PIDFILE" ]; then
    local pid
    pid="$(cat "$PIDFILE" 2>/dev/null || true)"
    if is_our_pid "$pid"; then
      kill "$pid" 2>/dev/null || true
      say "Stopped previous window (pid $pid)"
    fi
    rm -f "$PIDFILE"
  fi
}

if [ "$MODE" = stop ]; then
  if [ ! -f "$PIDFILE" ]; then
    warn "No $PIDFILE; no detached window was started"
    exit 0
  fi
  pid="$(cat "$PIDFILE" 2>/dev/null || true)"
  if is_our_pid "$pid"; then
    kill "$pid" 2>/dev/null || true
    ok "Stopped (pid $pid)"
  else
    warn "pid ${pid:-?} is not a running Koine window; removing stale state"
  fi
  rm -f "$PIDFILE"
  exit 0
fi

# Resolve extra file arguments before changing directory.
RESOLVED_FILES=()
for arg in "${FILES[@]}"; do
  if [ -f "$ORIGINAL_PWD/$arg" ]; then
    RESOLVED_FILES+=("$(cd "$(dirname "$ORIGINAL_PWD/$arg")" && pwd)/$(basename "$arg")")
  else
    RESOLVED_FILES+=("$arg")
  fi
done
FILES=("${RESOLVED_FILES[@]}")

# The dev binary is tied to Vite at compile time (devUrl in tauri.conf.json).
ensure_container() {
  podman container exists "$CONTAINER" 2>/dev/null || die "container '$CONTAINER' does not exist"
  if [ "$(podman inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null)" != "true" ]; then
    say "Starting container $CONTAINER"
    podman start "$CONTAINER" >/dev/null
  fi
}

ensure_vite() {
  if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
    ok "Vite already running on :$PORT"
    return
  fi
  say "Starting Vite on :$PORT"
  podman exec -d -u 1000 -w "$APP" "$CONTAINER" \
    sh -c "npx vite --host 127.0.0.1 > /tmp/koine-vite.log 2>&1"
  for _ in $(seq 1 40); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null; then
      ok "Vite is ready"
      return
    fi
    sleep 0.5
  done
  tail -20 /tmp/koine-vite.log >&2 || true
  die "Vite failed to start on :$PORT"
}

ensure_container
ensure_vite

if [ "$BUILD" = 1 ]; then
  say "Building (incremental)"
  podman exec -u 1000 -w "$APP/src-tauri" "$CONTAINER" cargo build
fi
[ -x "$BIN" ] || die "missing binary $BIN; run without --no-build"

if [ "$HEADLESS" = 1 ]; then
  podman exec -u 1000 "$CONTAINER" bash -lc \
    'pgrep -x Xvfb >/dev/null 2>&1 || (nohup Xvfb :99 -screen 0 1400x900x24 >/tmp/koine-xvfb99.log 2>&1 & sleep 1)'
fi

if [ "$HEADLESS" = 0 ] && [ "$BACKEND" = auto ]; then
  if [ -S "$WAYLAND_SOCKET" ]; then BACKEND=wayland; else BACKEND=x11; fi
fi

if [ "$HEADLESS" = 0 ] && [ "$BACKEND" = wayland ] && [ ! -S "$WAYLAND_SOCKET" ]; then
  die "Wayland socket $WAYLAND_SOCKET is missing; try --x11"
fi

stop_existing
: > "$LOGF"
say "Opening Koine window (mode $MODE, headless $HEADLESS, backend $BACKEND, log $LOGF)"

if [ -z "${KOINE_PLUGINS_DIR:-}" ]; then
  if [ -d "$ROOT/plugins" ]; then
    KOINE_PLUGINS_DIR="$ROOT/plugins"
  elif [ -d "$ROOT/../plugins/plugins" ]; then
    KOINE_PLUGINS_DIR="$(cd "$ROOT/../plugins" && pwd)/plugins"
  elif [ -d "$ROOT/../koine-plugins/plugins" ]; then
    KOINE_PLUGINS_DIR="$(cd "$ROOT/../koine-plugins" && pwd)/plugins"
  else
    KOINE_PLUGINS_DIR="$ROOT/plugins"
  fi
fi
export KOINE_PLUGINS_DIR

if [ "$HEADLESS" = 1 ]; then
  APP_PID="$(podman exec -u 1000 -w "$APP" \
    -e DISPLAY=:99 -e GDK_BACKEND=x11 -e WEBKIT_DISABLE_COMPOSITING_MODE=1 \
    -e GTK_IM_MODULE=gtk-im-context-simple -e XMODIFIERS=@im=none \
    -e "KOINE_PLUGINS_DIR=$KOINE_PLUGINS_DIR" \
    "$CONTAINER" sh -c \
    'nohup ./src-tauri/target/debug/koine "$@" >> /tmp/koine-window.log 2>&1 & echo $!' \
    sh "${FILES[@]}")"
  APP_PID="$(printf '%s' "$APP_PID" | tr -dc '0-9')"
else
  if [ "$BACKEND" = wayland ]; then
    export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$UID_N}"
    export WAYLAND_DISPLAY="$(basename "$WAYLAND_SOCKET")"
    export GDK_BACKEND=wayland
  else
    export DISPLAY="$DISPLAY_N"
    export GDK_BACKEND=x11
    XA="$(ls -t "/run/user/$UID_N"/.mutter-Xwaylandauth.* 2>/dev/null | head -1 || true)"
    [ -n "$XA" ] || die "no /run/user/$UID_N/.mutter-Xwaylandauth.* found for display $DISPLAY_N"
    export XAUTHORITY="$XA"
    ok "Display $DISPLAY_N, auth $(basename "$XA")"
  fi
  ( cd "$APP" && exec nohup "$BIN" "${FILES[@]}" ) >> "$LOGF" 2>&1 &
  APP_PID=$!
fi
[ -n "$APP_PID" ] || die "failed to launch Koine"
printf '%s\n' "$APP_PID" > "$PIDFILE"

sleep 3
if ! kill -0 "$APP_PID" 2>/dev/null; then
  warn "Koine exited immediately:"
  sed -n '1,30p' "$LOGF" >&2 || true
  rm -f "$PIDFILE"
  exit 1
fi
if grep -qE 'Could not open X display|Authorization required|failed to load|panicked' "$LOGF" 2>/dev/null; then
  warn "Koine log reports an error:"
  grep -nE 'Could not open X display|Authorization required|failed to load|panicked' "$LOGF" >&2 || true
  kill "$APP_PID" 2>/dev/null || true
  rm -f "$PIDFILE"
  exit 1
fi
ok "Window is running (pid $APP_PID)"
if [ "$MODE" = fg ]; then
  trap 'kill "$APP_PID" 2>/dev/null || true; rm -f "$PIDFILE"' EXIT INT TERM
  while kill -0 "$APP_PID" 2>/dev/null; do sleep 1; done
  rm -f "$PIDFILE"
else
  say "Stop it with: tools/openwindow.sh --stop"
fi

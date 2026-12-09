#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
DIST_MODE="${1:-}"

echo "=== [1/4] Building customized Agent Core (agent_core) ==="
(
  cd "$ROOT_DIR/agent_core"
  cargo build --release -p codex-app-server --bin agent_core
)

AGENT_CORE_BIN="$ROOT_DIR/agent_core/target/release/agent_core"
if [[ ! -x "$AGENT_CORE_BIN" ]]; then
  echo "ERROR: Expected built binary at $AGENT_CORE_BIN" >&2
  exit 1
fi

echo "=== [2/4] Staging agent_core binary into Desktop assets ==="
mkdir -p "$ROOT_DIR/packages/desktop/assets/agent-core-bin"
cp "$AGENT_CORE_BIN" "$ROOT_DIR/packages/desktop/assets/agent-core-bin/agent_core"
chmod +x "$ROOT_DIR/packages/desktop/assets/agent-core-bin/agent_core"
export DFT_AGENT_CORE_BIN="$ROOT_DIR/packages/desktop/assets/agent-core-bin/agent_core"
export DFT_CODEX_BIN="$DFT_AGENT_CORE_BIN"

echo "=== [3/4] Installing dependencies and building workspaces (Node 22+) ==="
(
  cd "$ROOT_DIR"
  npm ci
  if [[ "$DIST_MODE" == "--dist" ]]; then
    DESKTOP_BUILDER_CONFIG="$(mktemp "${TMPDIR:-/tmp}/eda-desktop-builder.XXXXXX.json")"
    trap 'rm -f "$DESKTOP_BUILDER_CONFIG"' EXIT
    printf '{"extends":"%s/packages/desktop/electron-builder.yml","deb":{"compression":"gz"},"rpm":{"fpm":["--rpm-compression=gzip"]}}' "$ROOT_DIR" > "$DESKTOP_BUILDER_CONFIG"
    npm run build:desktop -- --publish never --linux --x64 --config "$DESKTOP_BUILDER_CONFIG"
  else
    npm run build:server
    npm run build:app-deps
  fi
)

if [[ "$DIST_MODE" == "--dist" ]]; then
  echo "=== [4/4] Build complete ==="
  echo "Done! Desktop packages are in packages/desktop/release/"
else
  echo "=== [4/4] Starting EDA Agent Studio v1.0 Desktop (dev mode) ==="
  (
    cd "$ROOT_DIR/packages/desktop"
    npm run dev
  )
fi

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

REBUILD=0
for arg in "$@"; do
  case "$arg" in
    --rebuild)
      REBUILD=1
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./scripts/demo.sh [--rebuild]

Starts Hearth Finance in full-stack demo mode (HEARTH_DEMO_MODE=1) on http://127.0.0.1:8080
with an ephemeral encrypted SQLCipher database and deterministic 12-month household dataset.

Options:
  --rebuild   Force rebuilding the frontend SPA (pnpm install --frozen-lockfile && pnpm build)
  -h, --help  Show this help message

Environment overrides:
  HEARTH_HOST  Bind address (default: 127.0.0.1)
  HEARTH_PORT  Bind port (default: 8080)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      echo "Run './scripts/demo.sh --help' for usage." >&2
      exit 1
      ;;
  esac
done

if [[ "$REBUILD" -eq 1 || ! -d "$ROOT_DIR/dist" ]]; then
  echo "==> Building Hearth Finance frontend (dist/)..."
  pnpm install --frozen-lockfile
  pnpm build
fi

HOST="${HEARTH_HOST:-127.0.0.1}"
PORT="${HEARTH_PORT:-8080}"

echo "==> Starting Hearth Finance in demo mode at http://${HOST}:${PORT}"
echo "    (Synthetic household: Alex & Sam — press Ctrl+C to stop)"

exec env \
  HEARTH_DEMO_MODE=1 \
  HEARTH_HOST="$HOST" \
  HEARTH_PORT="$PORT" \
  cargo run -p hearth-server

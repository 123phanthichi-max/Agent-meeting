#!/usr/bin/env bash
set -euo pipefail

if [[ -z "${BRIDGE_TOKEN:-}" ]]; then
  echo "ERROR: set BRIDGE_TOKEN in the server's private environment." >&2
  exit 1
fi
if (( ${#BRIDGE_TOKEN} < 24 )); then
  echo "ERROR: BRIDGE_TOKEN must be at least 24 characters." >&2
  exit 1
fi

export SERVER_TERMINAL_ENABLED=true
export SERVER_WORKSPACE_ROOT="${SERVER_WORKSPACE_ROOT:-$PWD/shared-workspace}"
export DATA_DIR="${DATA_DIR:-$PWD/data}"
export HOST="${HOST:-127.0.0.1}"
export PORT="${PORT:-8787}"

mkdir -p "$SERVER_WORKSPACE_ROOT" "$DATA_DIR"
echo "AgentHub shared terminal enabled."
echo "Workspace: $SERVER_WORKSPACE_ROOT"
echo "Listening on $HOST:$PORT"
if [[ "$HOST" == "0.0.0.0" ]]; then
  echo "WARNING: bind only behind HTTPS reverse proxy/firewall; do not expose plain HTTP to the public internet." >&2
fi
exec node src/server.js

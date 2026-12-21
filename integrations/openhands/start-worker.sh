#!/usr/bin/env bash
set -euo pipefail

: "${BRIDGE_URL:?Set BRIDGE_URL to the reachable AgentHub relay URL}"
: "${BRIDGE_TOKEN:?Set BRIDGE_TOKEN in this runtime secret environment}"
: "${WORKSPACE_ROOT:?Set WORKSPACE_ROOT to the approved OpenHands workspace directory}"

export AGENT_KIND="openhands"
export AGENT_NAME="${AGENT_NAME:-OpenHands}"
export AGENT_ID="${AGENT_ID:-openhands-worker}"

if [[ ! -d "$WORKSPACE_ROOT" ]]; then
  echo "WORKSPACE_ROOT is not a directory: $WORKSPACE_ROOT" >&2
  exit 2
fi

echo "Starting AgentHub sidecar for OpenHands."
echo "Workspace: $WORKSPACE_ROOT"
echo "The sidecar is a separate worker process; it does not control the native OpenHands model or UI."
exec node "$(dirname "$0")/../../src/agent.js"

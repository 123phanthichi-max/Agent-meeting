#!/usr/bin/env bash
set -euo pipefail

: "${BRIDGE_URL:?Set BRIDGE_URL to the reachable AgentHub relay URL}"
: "${BRIDGE_TOKEN:?Set BRIDGE_TOKEN in this runtime's secret environment}"
: "${WORKSPACE_ROOT:?Set WORKSPACE_ROOT to the approved Arena project directory}"

export AGENT_KIND="arena"
export AGENT_NAME="${AGENT_NAME:-Arena}"
export AGENT_ID="${AGENT_ID:-arena-worker}"

if [[ ! -d "$WORKSPACE_ROOT" ]]; then
  echo "WORKSPACE_ROOT is not a directory: $WORKSPACE_ROOT" >&2
  exit 2
fi

echo "Starting AgentHub sidecar for Arena."
echo "Workspace: $WORKSPACE_ROOT"
echo "The sidecar is a separate worker process; it does not control Arena's native model or UI."
exec node "$(dirname "$0")/../../src/agent.js"

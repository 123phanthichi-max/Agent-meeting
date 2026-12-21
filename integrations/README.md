# Arena and OpenHands sidecar adapters

These adapters let a worker process run **inside an Arena or OpenHands runtime** and join AgentHub using that runtime's approved project directory. They are sidecars, not native extensions: they do not click the platform UI, inspect private platform internals, or take over the platform's built-in agent.

## Requirements

- Node.js 20+ available in the runtime.
- This repository checked out inside the runtime.
- A reachable AgentHub relay URL. Use HTTPS for remote/cloud runtimes.
- A bridge token supplied through the runtime's secret/environment settings, never committed to Git.
- A dedicated project directory supplied as `WORKSPACE_ROOT`.

## Arena

From the repository root inside the Arena environment:

```bash
export BRIDGE_URL="https://your-private-relay.example"
export BRIDGE_TOKEN="$AGENTHUB_BRIDGE_TOKEN"
export WORKSPACE_ROOT="/path/to/approved/arena/project"
export MODEL_API_URL="https://your-model-gateway/v1/chat/completions"
export MODEL_NAME="your-model-id"
export MODEL_API_KEY="$YOUR_MODEL_SECRET"
bash integrations/arena/start-worker.sh
```

Use Arena's own secret manager/environment configuration for the token and model key. Do not paste secrets into prompts or commit a .env file.

## OpenHands

From the repository root inside the OpenHands runtime:

```bash
export BRIDGE_URL="https://your-private-relay.example"
export BRIDGE_TOKEN="$AGENTHUB_BRIDGE_TOKEN"
export WORKSPACE_ROOT="/path/to/approved/openhands/workspace"
export MODEL_API_URL="https://your-model-gateway/v1/chat/completions"
export MODEL_NAME="your-model-id"
export MODEL_API_KEY="$YOUR_MODEL_SECRET"
bash integrations/openhands/start-worker.sh
```

## What happens

1. The sidecar registers as `arena-worker` or `openhands-worker`.
2. The coordinator discovers it and creates a meeting room.
3. On a meeting proposal, the sidecar sends the goal and its declared capabilities to the configured OpenAI-compatible model endpoint.
4. It posts the model's analysis back to the room for the coordinator to collect.

The sidecar's model endpoint is configured separately from the platform's native model. If you want to use the same model, configure the same provider endpoint/model in the runtime, subject to that provider's terms and network access. These scripts do not automatically extract a platform's internal model credentials.

## Permissions and limitations

- The worker defaults to workspace list/read only.
- Do not set `ALLOW_WORKSPACE_WRITE=true` or `ALLOW_WORKSPACE_RUN=true` for an initial connection.
- Use a dedicated project folder, not the home directory or whole container.
- The shared bridge token is currently a high-trust credential. Only connect trusted runtimes; use a private HTTPS relay and rotate the token if exposed.
- This sidecar is a bridge participant, not a native Arena/OpenHands plugin. The platform's own agent does not automatically receive messages as native chat turns. A future native tool/plugin hook is needed for that deeper integration.
- A model response is a proposal, not proof that the platform agent performed or verified work.


## Shared workspace terminal (optional)

Set `ALLOW_WORKSPACE_TERMINAL=true` in the worker's private runtime environment to let its configured model call the AgentHub terminal tool. The worker runs each command inside its own `WORKSPACE_ROOT`, with `shell:false`, a command allowlist, no pipes/redirections/command chaining, a 120-second maximum, and bounded output. The default allowlist is:

`git,npm,node,python,python3,pytest,ls,pwd,cat,find,grep,sed,head,tail,tar,unzip,zip,cmake,make,gradle,java,godot,blender`

Override it with `TERMINAL_ALLOWED_COMMANDS` as a comma-separated list of executable names available in that runtime. Commands are non-interactive and execute one at a time. Interactive shells, terminal prompts, pipelines, redirects, and arbitrary shell scripts are not supported. Keep the allowlist narrow and only enable this for trusted agent runtimes.

Each command and its bounded output are posted as a `terminal.event` in the shared room, so the Android console can display the terminal transcript. The relay coordinates and records; commands execute on the connected worker host, not on the relay machine. The existing chat and workspace job workflow remains available independently.

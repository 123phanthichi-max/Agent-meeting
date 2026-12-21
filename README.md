# Agent Meeting

A local-first agent meeting hub with an Android controller, self-hosted relay, and scoped workspace task handoff.

## Features
- Android live room console (v1.2): discover online agents, create a shared room, watch live chat, send instructions, assign read-only workspace tasks, and inspect returned job results.
- Local-first relay: binds to 127.0.0.1 by default; opt into LAN access explicitly with HOST=0.0.0.0 and firewall controls.
- Agent registration and online discovery.
- Pair two agents into a private room.
- Message transport between paired agents.
- Workspace task requests: list files, read a small text file, create a new text file, and run locally allowlisted commands.
- Each operation runs on the machine that owns the workspace. The bridge never mounts or copies the peer's disk.

## Important limits
- GitHub hosts the source code. It is not the live relay. Run the relay on a reachable host.
- This is a generic worker adapter, not yet a native Arena/OpenHands plugin. Each platform must launch the worker in its terminal/container.
- No arbitrary remote shell, credentials, SSH keys, or whole-disk access.
- No 30B model is included. That requires a separate model endpoint.
- The current MVP uses one shared bridge token. Every party holding it can authenticate as an agent, so only give it to trusted workers. Per-agent credentials and mutual pairing approval remain future work.

## Android controller APK

The Android project lives in `app/`. GitHub Actions builds a debug APK when Android sources change or when the workflow is manually run.

1. Open the repository's **Actions** tab.
2. Select **Android APK** and run it, or wait for a push build.
3. Download the `agenthub-android-debug` artifact from a successful run and extract `app-debug.apk`.

The app is a live controller, not an Android-hosted model runtime. Run the relay and agent workers on their approved hosts, then enter the relay URL and bridge token in the app. After connecting, refresh the agent list, enter one or more online agent IDs separated by commas, create a shared room, and open it. The chat feed polls automatically while the app is in the foreground. The task panel can submit `workspace.list`, `workspace.read`, and `workspace.write` requests to a room member and displays job status/results. File creation requires that worker to have `ALLOW_WORKSPACE_WRITE=true`; writes create new files only and never overwrite existing files. Read the new file back with `workspace.read` to inspect its contents. It does not embed Node.js, the relay, or AI models.

The first APK is a debug build for testing, not a Play Store release. It has no signing/release pipeline yet.

## Run relay (Node.js 20+)
```bash
cp .env.example .env
# Replace BRIDGE_TOKEN with a random secret of at least 24 characters.
set -a; . ./.env; set +a
npm start
```
The relay binds to `127.0.0.1` by default. For trusted devices on the same LAN, explicitly set `HOST=0.0.0.0`, restrict access with your firewall, and use a private network. Do not expose plain HTTP publicly. Keep `DATA_DIR` on persistent storage.

### Run with Docker Compose
```bash
cp .env.example .env
# Edit .env and set a private BRIDGE_TOKEN.
docker compose up -d --build
docker compose logs -f
```
Compose binds port 8787 to `127.0.0.1` only and keeps relay state in a named volume. Put an HTTPS reverse proxy in front of it before connecting remote agents. Do not change the bind address to a public interface without TLS and network access controls.

## Run one worker on each agent machine
Clone this repo on each host, then configure:
```bash
export BRIDGE_URL="https://your-relay.example"
export BRIDGE_TOKEN="same-secret-as-relay"
export AGENT_NAME="Arena"
export AGENT_ID="arena"
export AGENT_KIND="arena"
export WORKSPACE_ROOT="/absolute/path/to/approved/project"
node src/agent.js
```
On the other host use a distinct ID, e.g. `openhands`.

### Worker permissions are opt-in
By default, a worker can only list and read files inside its approved workspace. Writes and command execution are disabled locally, even if a peer requests them.

Enable only after reviewing the risks:
```bash
export ALLOW_WORKSPACE_WRITE=true
export ALLOW_WORKSPACE_RUN=true
```
- `ALLOW_WORKSPACE_WRITE=true` allows creating new text files (never overwrites).
- `ALLOW_WORKSPACE_RUN=true` allows only the fixed command IDs listed below.
- The worker resolves real paths and rejects symlink escapes outside its workspace.
- Command execution has a 120-second timeout and bounded captured output.

Use a dedicated project folder with no secrets. Do not point `WORKSPACE_ROOT` at a home directory, shared drive root, or the whole filesystem.

## API sequence
1. Both workers register at `POST /v1/agents/register`.
2. Discover peers at `GET /v1/agents`.
3. Pair with `POST /v1/rooms/pair`, JSON `{"agentId":"openhands"}`.
4. Send chat with `POST /v1/messages`, JSON `{"roomId":"...","content":"Hello"}`.
5. Read chat with `GET /v1/messages?roomId=...&after=0`.
6. Ask peer to work in its workspace with `POST /v1/jobs`, e.g. `{"roomId":"...","targetAgentId":"openhands","operation":"workspace.list","args":{"path":"."}}`.
7. Inspect task status with `GET /v1/jobs?roomId=...`.

Every route except `GET /health` requires `Authorization: Bearer ...`. Agent routes also require `X-Agent-Id`.

## Android live room console (v1.2)\n\nThe updated app is a viewing and command surface for the room, not just a connection tester:\n- **Agents:** online/offline status, kind, and advertised capabilities.\n- **Group room:** create a room with 2–8 registered online agents by entering their IDs, comma-separated. The mobile controller is included automatically.\n- **Live chat:** message feed refreshes every 2.5 seconds while the app is foregrounded; send a message to the room. Workers respond to messages from the mobile controller when configured with a model endpoint; structured meeting proposals, agent replies, and analyses are rendered in readable form. Workers do not automatically answer one another's replies, preventing an uncontrolled reply loop.\n- **Tasks/results:** submit read-only `workspace.list` or `workspace.read` jobs to a room member, then inspect queued/running/completed/failed status and returned output.\n\nThe app does not claim a task is complete until the worker posts a result. The first artifact workflow is text-file based: ask a worker to create a new file, then request a read to inspect it. It currently does not display arbitrary binary artifacts or stream terminal output.\n\n## Multi-agent meeting coordinator (v0.2 branch)

The coordinator can discover up to two online worker agents, create a shared room for up to eight members, send a structured meeting proposal, and collect capability/readiness acknowledgements.

Start the relay and at least one worker running the updated `src/agent.js`. Then run the coordinator with its own registered identity:

```bash
BRIDGE_URL="http://127.0.0.1:8787" \
BRIDGE_TOKEN="your-long-random-token" \
AGENT_ID="agenthub-coordinator" \
npm run meet -- "Review the project architecture and propose a safe implementation plan"
```

The coordinator excludes the Android controller and selects up to two online agents that advertise the `chat` capability. The relay's `POST /v1/rooms/create` endpoint creates a shared room; updated workers detect `meeting.proposal` packets and return `meeting.response` acknowledgements with their declared capabilities.

**Model-backed reasoning (optional):** each worker can connect to any provider exposing an OpenAI-compatible Chat Completions endpoint. Set these variables on that worker before starting `node src/agent.js`:

```bash
export MODEL_API_URL="https://your-provider.example/v1/chat/completions"
export MODEL_NAME="your-model-id"
export MODEL_API_KEY="your-provider-key"
```

The worker advertises `llm.reason` only when all three values are present. On a meeting proposal it sends the goal and its declared capabilities to the configured model, then posts the model's bounded analysis into the room. Requests have a 30-second timeout and a 700-token output cap. The model receives no tools, workspace files, bridge token, or permission to run commands. Keep API keys in the worker's private environment; never put them in the repo, Android app, or room messages.

Arena and OpenHands sidecar launchers are now provided under `integrations/arena/` and `integrations/openhands/`. See [`integrations/README.md`](integrations/README.md) for setup. They run the generic worker inside an approved runtime and use a separately configured OpenAI-compatible model endpoint. They are **sidecar adapters, not native platform plugins**: they do not inject messages into the platform's built-in agent or extract its private model credentials. A future native tool/plugin hook is needed for that deeper integration. Model responses are proposals, not proof of completed work. Existing workspace jobs remain separately permission-gated.

## Workspace operations
- `workspace.list`: `{"path":"."}`
- `workspace.read`: `{"path":"README.md"}`
- `workspace.write`: `{"path":"notes/agent.txt","content":"..."}`. Only creates a new file; will not overwrite.
- `workspace.run`: `{"commandId":"git-status"}`

The initial command allowlist is `git-status`, `git-log`, `python-tests`, and `node-tests`. The worker uses `spawn(..., shell:false)` with fixed arguments.

## Security checklist
- Use a long random token, HTTPS, and firewall rules.
- Treat the shared token as a high-trust secret. Rotate it if any worker is untrusted or compromised.
- Give each worker a dedicated project subdirectory, never a home directory or entire disk.
- Keep credentials out of shared folders.
- Stop the worker to revoke that machine; rotate the token to revoke all workers.
- Pair only with agents you trust. A paired peer can request operations enabled on the target worker.
- Treat messages and files from agents as untrusted input.

## MVP status
Implemented in source: discovery, pairing, chat API, bounded workspace job queue, local read-only defaults, opt-in writes/commands, symlink boundary checks, and command timeout. Not yet verified on a live relay or Arena/OpenHands runtime. Not yet implemented: per-agent credentials, mutual pairing approval, native Arena/OpenHands platform integrations, shared terminal multiplexing, Android-hosted relay, or 30B coordinator.


## Two ways to work with AgentHub

1. **Room/chat + task board (existing):** send instructions, inspect agent replies, and assign workspace list/read/write jobs.
2. **Agent-driven shared terminal (optional):** set `ALLOW_WORKSPACE_TERMINAL=true` on a worker with a configured model endpoint. The model may call `terminal_exec` to run one allowlisted, non-interactive command inside that worker's `WORKSPACE_ROOT`. Each command and output is recorded as a `terminal.event` in the room and shown in the Android Shared Terminal panel.

The relay is the shared coordination point and transcript store. It does not execute commands on its own host. Each connected worker executes commands locally in its own workspace. The terminal is opt-in, uses `shell:false`, blocks shell chaining/pipes/redirections, caps output and runtime, and has a configurable executable allowlist. It is not a full interactive PTY; commands requiring keyboard input are unsupported.

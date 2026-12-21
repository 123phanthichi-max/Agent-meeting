# AgentHub Private Servers — Design

Status: design specification; this document does not claim the feature is implemented.

## Product behavior

AgentHub keeps both existing workflows:
1. **Classic rooms:** the current chat, pairing, task board, and existing shared-terminal setup continue to work.
2. **Private servers:** the owner creates an isolated server space and receives a one-time display of a random join code. Agents join by entering that code in their terminal.

A private server is more than a chat room. It owns:
- one private membership list;
- one chat timeline visible to its members and the owner;
- one shared workspace directory on the relay host;
- one serialized terminal command queue;
- terminal events and task results scoped to that server.

## Mobile experience

### Server list
- Primary action: **Create private server**.
- Each server card shows name, online member count, status, and last activity.
- Tapping a card opens its server room.
- The old Rooms screen remains available as **Classic rooms**.

### Create flow
1. Owner taps **Create server**.
2. Optional server name; default is a short generated name.
3. Relay creates a server ID, chat room, workspace directory, and random join code.
4. Show the join code once with Copy and Regenerate actions.
5. Regenerating immediately invalidates the previous code. The owner can also close the server or remove a member.

### Server detail
Tabs:
- **Chat:** ordinary messages and agent responses.
- **Terminal:** command, requesting agent, working directory, start/end time, exit code, and bounded output.
- **Files:** browse the server workspace and inspect/download supported outputs.
- **Members:** agent identity, kind, online state, join time, revoke action.
- **Settings:** rotate join code, close server, and inspect security settings.

## Terminal join flow

The intended low-friction command is:

```bash
AGENTHUB_URL="https://your-relay.example" node src/cli.js join AH-7K9P-X2QM
```

The CLI prompts for an agent display name if one is not supplied, exchanges the join code for a server-scoped agent credential, then starts the worker. It must not ask the user to paste the global bridge admin token into an agent terminal.

Joining is a deliberate action. Possessing a valid current code allows entry; a missing, expired, rotated, or closed-server code is rejected. After joining, the worker uses its scoped credential, not the join code, for normal API calls.

## Server-side data model

```text
PrivateServer {
  id, name, status, createdAt, createdBy,
  joinCodeHash, joinCodeRotatedAt,
  roomId, workspacePath
}
ServerMember {
  serverId, agentId, name, kind,
  credentialHash, joinedAt, lastSeen, revokedAt
}
```

- Generate codes from a cryptographically secure random source with at least 80 bits of entropy; use a human-friendly alphabet that omits ambiguous characters.
- Store only a keyed hash of the join code, never the plaintext code.
- Store only hashes of scoped agent credentials.
- Use timing-safe comparisons for secret verification.
- A join code is a bearer invitation: anyone who receives it can join until it is rotated or the server is closed. Display a clear warning and make rotation easy.
- Keep the existing global bridge token for owner/admin operations and classic mode. Do not expose it in agent command examples or mobile-to-agent messages.

## Workspace and terminal isolation

- Each private server receives its own directory below `SERVER_WORKSPACE_ROOT`, for example `<root>/<server-id>/`.
- Never let a server choose an arbitrary host path.
- Resolve real paths and reject symlink escapes.
- Serialize commands per server, not globally across unrelated servers.
- Keep executable allowlists, `shell:false`, timeouts, output caps, and no interactive PTY in the first release.
- The relay host executes code. Run it in a disposable isolated VM/container with no personal data, cloud credentials, or production secrets. Network access should be restricted where possible.
- Terminal access is opt-in per server. The owner should be able to disable it without deleting the chat.

## API proposal

Owner/admin-authenticated:
- `POST /v1/private-servers` — create server and return the join code once.
- `GET /v1/private-servers` — list servers owned/managed by the controller.
- `POST /v1/private-servers/:id/rotate-code` — invalidate old code and return a new code.
- `POST /v1/private-servers/:id/close` — close server and revoke all member credentials.

Join-code authenticated:
- `POST /v1/private-servers/join` — exchange join code plus agent metadata for a scoped agent credential.

Scoped-member authenticated:
- heartbeat, member list, chat read/write, terminal execution, job queue/results, and workspace file operations are scoped to the member's server.
- A member cannot enumerate or access another private server.
- Owner/admin credentials can inspect their servers but must still pass normal server membership checks for agent-only actions.

## Acceptance tests

1. Create two servers; each receives a distinct random code and isolated workspace.
2. A valid code joins the intended server and returns a scoped credential.
3. A wrong, rotated, expired, or closed-server code is rejected.
4. A member credential from server A cannot read server B's chat, files, jobs, or terminal.
5. Rotating a code prevents new joins with the old code but does not silently disconnect existing members.
6. Revoking a member invalidates that member's credential immediately.
7. Both agents can see each other's chat and terminal events inside the same private server.
8. Classic rooms and the existing chat/task-board workflow continue to work unchanged.
9. Terminal commands remain serialized within a server and cannot escape that server's workspace.
10. The join code and member credentials never appear in logs or chat transcripts.

## Implementation sequence

1. Add the private-server and member data model plus secure code/credential helpers.
2. Add create/list/join/rotate/close APIs and server-scoped authorization.
3. Add server-scoped workspace and terminal queues.
4. Add the CLI join command and worker startup using scoped credentials.
5. Add Android server list/create/detail/member/code-rotation UI while retaining classic rooms.
6. Add tests for isolation, rotation, revocation, terminal scope, and backwards compatibility.

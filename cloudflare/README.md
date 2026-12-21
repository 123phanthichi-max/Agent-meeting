# AgentHub Cloudflare Relay (experimental)

This deployment target is a Cloudflare Workers rewrite of the AgentHub HTTP relay.
It does not run the original Node server inside Workers.

## Included in v1
- Admin-authenticated mobile registration and private-server creation.
- Random invite codes and scoped member credentials.
- Agent heartbeat and presence.
- Private/classic room listing and chat.
- Basic job queue endpoints used by the existing agent worker.

## Deliberately disabled
- Shared terminal execution and arbitrary shell commands.
- Host filesystem/workspace persistence.
- Any command that executes code on the Cloudflare Worker.

The relay is a coordination/chat service, not an AI model host. Agents still run
on their own machines and connect over HTTPS. Do not give an agent an admin token;
join it with a current invite code instead.

## Deploy
1. In Cloudflare Workers & Pages, open the existing Worker named `green-rain-690a`.
2. Create a Worker secret named `ADMIN_TOKEN` with a long random value (at least 32 random bytes). Do not put the value in source code or commit it.
3. In the Worker editor, enable the Durable Objects binding:
   - Variable: `HUB`
   - Class: `AgentHubState`
   - Migration: create SQLite-backed class `AgentHubState` (migration tag `v1`).
4. Replace the starter code with `cloudflare/worker.js`, and set the Worker entry point accordingly, or deploy this repository with Wrangler using `wrangler.jsonc`.
5. Verify `GET /health` returns `service: agenthub-cloudflare-relay` and `terminal: false`.

## Mobile setup
- Relay URL: your existing `workers.dev` URL.
- Bridge token: the value you set locally as the Worker secret `ADMIN_TOKEN`.
- Connect/register in the Android app, then create a private server.
- Keep the admin token private. Agents join using the invite code only.

## Important limitations
- The first version stores state in one Durable Object SQLite-backed storage namespace.
- This is a small-scale prototype. Keep chat history modest and monitor Worker/DO quotas.
- The legacy CLI/agent worker supports more operations than this cloud version. In particular,
  workspace operations are not backed by a shared filesystem here, and terminal is disabled.
- Do not merge this branch into the main self-hosted server branch without review.

import { handleMcp } from "./mcp.js";

const TTL = 45_000;
const MAX_BODY = 1_048_576;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,x-agent-id",
      "access-control-allow-methods": "GET,POST,DELETE,OPTIONS"
    }
  });
}
function clean(v) {
  return String(v ?? "").trim().replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 48);
}
function online(a) { return !!a && Date.now() - a.lastSeen < TTL; }
function uuid() { return crypto.randomUUID(); }
function randomText(n) {
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map(b => ALPHABET[b % ALPHABET.length]).join("");
}
async function hash(v) {
  const bytes = new TextEncoder().encode(String(v));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a, b) {
  a = String(a || ""); b = String(b || "");
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}
function newJoinCode() {
  const s = randomText(16);
  return "AH-" + s.slice(0, 8) + "-" + s.slice(8);
}
function newCredential() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const x of b) binary += String.fromCharCode(x);
  return "ahm_" + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
function initialState() {
  return { agents: {}, rooms: {}, messages: [], jobs: {}, terminalEvents: [], privateServers: {} };
}
async function bodyOf(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) throw new Error("BODY_TOO_LARGE");
  return raw ? JSON.parse(raw) : {};
}

export class AgentHubState {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  async fetch(request) {
    return this.ctx.blockConcurrencyWhile(async () => {
      let state = await this.ctx.storage.get("state") || initialState();
      const save = async () => { await this.ctx.storage.put("state", state); };
      const url = new URL(request.url);
      const route = url.pathname;
      const method = request.method;
      if (method === "OPTIONS") return json({ ok: true });
      if (method === "GET" && route === "/health")
        return json({ ok: true, service: "agenthub-cloudflare-relay", version: "1.0.0", terminal: false });
      if (route === "/mcp") return handleMcp(request, state, save);

      let input = {};
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        try { input = await bodyOf(request); }
        catch (e) { return json({ error: e.message === "BODY_TOO_LARGE" ? "body_too_large" : "invalid_json" }, e.message === "BODY_TOO_LARGE" ? 413 : 400); }
      }
      const auth = request.headers.get("authorization") || "";
      const bearer = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      const admin = !!this.env.ADMIN_TOKEN && safeEqual(bearer, this.env.ADMIN_TOKEN);
      const id = clean(request.headers.get("x-agent-id") || "");
      const digest = bearer ? await hash(bearer) : "";
      let memberAuth = null;
      if (bearer && !admin) {
        for (const server of Object.values(state.privateServers)) {
          for (const member of Object.values(server.members || {})) {
            if (!member.revokedAt && safeEqual(member.credentialHash, digest)) {
              memberAuth = { server, member }; break;
            }
          }
          if (memberAuth) break;
        }
      }
      if (method === "POST" && route === "/v1/rooms/join") {
        const roomId = String(input.roomId || "").trim();
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(roomId))
          return json({ error: "room_not_joinable" }, 404);
        const privateServer = Object.values(state.privateServers).find(s => s.status === "open" && s.roomId === roomId);
        const room = privateServer ? state.rooms[privateServer.roomId] : null;
        if (!privateServer || !room || room.status !== "open")
          return json({ error: "room_not_joinable" }, 404);
        const name = clean(input.name || "Agent");
        const kind = clean(input.kind || "generic");
        if (!name) return json({ error: "agent_name_required" }, 400);
        const agentId = "ps-" + uuid();
        const credential = newCredential();
        const member = { id: agentId, name, kind, credentialHash: await hash(credential), joinedAt: Date.now(), lastSeen: Date.now(), revokedAt: null };
        privateServer.members[agentId] = member;
        state.agents[agentId] = { id: agentId, name, kind, capabilities: Array.isArray(input.capabilities) ? input.capabilities.slice(0, 30) : ["chat"], lastSeen: Date.now() };
        if (!room.members.includes(agentId)) room.members.push(agentId);
        await save();
        return json({ server: { id: privateServer.id, name: privateServer.name, status: privateServer.status, roomId: room.id, members: Object.values(privateServer.members).filter(m => !m.revokedAt).length }, room: { id: room.id }, agent: { id: agentId, name, kind }, credential }, 201);
      }
      if (method === "POST" && route === "/v1/private-servers/join") {
        const code = String(input.joinCode || "").trim().toUpperCase();
        if (!/^AH-[A-HJ-NP-Z2-9]{8}-[A-HJ-NP-Z2-9]{8}$/.test(code))
          return json({ error: "invalid_join_code" }, 401);
        const codeHash = await hash(code);
        const server = Object.values(state.privateServers).find(s => s.status === "open" && safeEqual(s.joinCodeHash, codeHash));
        if (!server) return json({ error: "invalid_or_revoked_join_code" }, 401);
        const room = state.rooms[server.roomId];
        if (!room || room.status !== "open") return json({ error: "server_room_missing" }, 500);
        const name = clean(input.name || "Agent");
        const kind = clean(input.kind || "generic");
        if (!name) return json({ error: "agent_name_required" }, 400);
        const agentId = "ps-" + uuid();
        const credential = newCredential();
        const member = { id: agentId, name, kind, credentialHash: await hash(credential), joinedAt: Date.now(), lastSeen: Date.now(), revokedAt: null };
        server.members[agentId] = member;
        state.agents[agentId] = { id: agentId, name, kind, capabilities: Array.isArray(input.capabilities) ? input.capabilities.slice(0, 30) : ["chat"], lastSeen: Date.now() };
        room.members.push(agentId);
        await save();
        return json({ server: { id: server.id, name: server.name, roomId: server.roomId }, agent: { id: agentId, name, kind }, credential }, 201);
      }
      if (!admin && !memberAuth) return json({ error: "unauthorized" }, 401);
      if (memberAuth && id && id !== memberAuth.member.id) return json({ error: "agent_identity_mismatch" }, 403);
      const effectiveId = memberAuth ? memberAuth.member.id : id;

      if (method === "POST" && route === "/v1/agents/register") {
        const name = clean(input.name);
        const aid = clean(input.id || name.toLowerCase());
        if (!name || !aid) return json({ error: "name_required" }, 400);
        if (memberAuth && aid !== effectiveId) return json({ error: "member_identity_locked" }, 403);
        state.agents[aid] = { id: aid, name, kind: clean(input.kind || "generic"), capabilities: Array.isArray(input.capabilities) ? input.capabilities.slice(0, 30) : [], lastSeen: Date.now() };
        await save();
        return json({ agent: state.agents[aid] }, 201);
      }
      if (method === "POST" && route === "/v1/private-servers") {
        if (!admin) return json({ error: "admin_only" }, 403);
        if (!state.agents[effectiveId]) return json({ error: "register_owner_first" }, 403);
        const serverId = uuid(), roomId = uuid(), joinCode = newJoinCode();
        const name = clean(input.name || "Private Server") || "Private Server";
        const owner = { id: effectiveId, name: state.agents[effectiveId].name, kind: "owner", credentialHash: null, joinedAt: Date.now(), lastSeen: Date.now(), revokedAt: null };
        state.privateServers[serverId] = { id: serverId, name, status: "open", createdAt: Date.now(), createdBy: effectiveId, joinCodeHash: await hash(joinCode), roomId, members: { [effectiveId]: owner } };
        state.rooms[roomId] = { id: roomId, members: [effectiveId], status: "open", createdAt: Date.now(), createdBy: effectiveId, privateServerId: serverId };
        await save();
        return json({ server: { id: serverId, name, status: "open", roomId, members: 1 }, joinCode }, 201);
      }
      if (method === "GET" && route === "/v1/private-servers") {
        const servers = Object.values(state.privateServers).filter(s => s.status === "open" && s.members[effectiveId] && !s.members[effectiveId].revokedAt)
          .map(s => ({ id: s.id, name: s.name, status: s.status, roomId: s.roomId, members: Object.values(s.members).filter(m => !m.revokedAt).length }));
        return json({ servers });
      }
      const ps = route.match(/^\/v1\/private-servers\/([a-f0-9-]+)\/(rotate-code|close|members)$/);
      if (ps) {
        const server = state.privateServers[ps[1]];
        if (!server || !server.members[effectiveId] || server.members[effectiveId].revokedAt) return json({ error: "private_server_not_found" }, 404);
        if (ps[2] === "members" && method === "GET") {
          return json({ members: Object.values(server.members).filter(m => !m.revokedAt).map(m => ({ id: m.id, name: m.name, kind: m.kind, online: online(state.agents[m.id]), joinedAt: m.joinedAt })) });
        }
        if (!admin || server.createdBy !== effectiveId) return json({ error: "owner_only" }, 403);
        if (ps[2] === "members" && method === "DELETE") {
          const target = clean(input.agentId);
          if (!target || target === server.createdBy || !server.members[target]) return json({ error: "invalid_member" }, 400);
          server.members[target].revokedAt = Date.now();
          if (state.agents[target]) state.agents[target].lastSeen = 0;
          await save();
          return json({ ok: true, revokedAgentId: target });
        }
        if (ps[2] === "rotate-code" && method === "POST") {
          const joinCode = newJoinCode(); server.joinCodeHash = await hash(joinCode); server.joinCodeRotatedAt = Date.now(); await save();
          return json({ joinCode });
        }
        if (ps[2] === "close" && method === "POST") {
          server.status = "closed";
          for (const m of Object.values(server.members)) m.revokedAt = Date.now();
          await save(); return json({ ok: true });
        }
      }
      if (method === "GET" && route === "/v1/agents") {
        const visible = memberAuth ? new Set(Object.keys(memberAuth.server.members)) : null;
        return json({ agents: Object.values(state.agents).filter(a => !visible || visible.has(a.id)).map(a => ({ ...a, online: online(a) })) });
      }
      if (!state.agents[effectiveId]) return json({ error: "register_agent_first" }, 403);
      if (method === "POST" && route === "/v1/agents/heartbeat") {
        state.agents[effectiveId].lastSeen = Date.now();
        if (memberAuth) memberAuth.member.lastSeen = Date.now();
        await save(); return json({ ok: true });
      }
      const roomFor = roomId => {
        const room = state.rooms[roomId];
        if (!room || room.status !== "open" || !room.members.includes(effectiveId)) return null;
        if (memberAuth && room.privateServerId !== memberAuth.server.id) return null;
        if (!memberAuth && room.privateServerId) {
          const ownerServer = state.privateServers[room.privateServerId];
          if (!admin || !ownerServer || ownerServer.createdBy !== effectiveId) return null;
        }
        return room;
      };
      if (method === "POST" && route === "/v1/rooms/create") {
        if (memberAuth) return json({ error: "private_server_members_cannot_create_classic_rooms" }, 403);
        const members = [...new Set([effectiveId, ...(Array.isArray(input.agentIds) ? input.agentIds.map(clean) : [])])];
        if (members.length < 2 || members.length > 8) return json({ error: "room_requires_2_to_8_members" }, 400);
        const missing = members.filter(mid => !state.agents[mid] || !online(state.agents[mid]));
        if (missing.length) return json({ error: "members_missing_or_offline", agents: missing }, 409);
        const room = { id: uuid(), members, status: "open", createdAt: Date.now(), createdBy: effectiveId };
        state.rooms[room.id] = room; await save(); return json({ room }, 201);
      }
      if (method === "POST" && route === "/v1/rooms/pair") {
        const other = clean(input.agentId);
        if (memberAuth && !memberAuth.server.members[other]) return json({ error: "agent_not_in_private_server" }, 403);
        if (!other || other === effectiveId || !state.agents[other]) return json({ error: "other_agent_not_found" }, 404);
        if (!online(state.agents[other])) return json({ error: "other_agent_offline" }, 409);
        let room = Object.values(state.rooms).find(r => r.status === "open" && r.members.includes(effectiveId) && r.members.includes(other) && (memberAuth ? r.privateServerId === memberAuth.server.id : !r.privateServerId));
        if (!room) {
          room = { id: uuid(), members: [effectiveId, other], status: "open", createdAt: Date.now(), ...(memberAuth ? { privateServerId: memberAuth.server.id } : {}) };
          state.rooms[room.id] = room; await save();
        }
        return json({ room });
      }
      if (method === "GET" && route === "/v1/rooms") {
        return json({ rooms: Object.values(state.rooms).filter(r => r.status === "open" && r.members.includes(effectiveId) && (memberAuth ? r.privateServerId === memberAuth.server.id : (!r.privateServerId || (admin && state.privateServers[r.privateServerId]?.createdBy === effectiveId))) ) });
      }
      if (method === "POST" && route === "/v1/messages") {
        const room = roomFor(input.roomId), content = String(input.content || "").slice(0, 12000);
        if (!room || !content.trim()) return json({ error: "valid_room_and_content_required" }, 400);
        const message = { id: uuid(), roomId: room.id, from: effectiveId, content, createdAt: Date.now() };
        state.messages.push(message); if (state.messages.length > 5000) state.messages = state.messages.slice(-4000);
        await save(); return json({ message }, 201);
      }
      if (method === "GET" && route === "/v1/messages") {
        const room = roomFor(url.searchParams.get("roomId"));
        if (!room) return json({ error: "room_access_denied" }, 403);
        const after = Number(url.searchParams.get("after") || 0);
        return json({ messages: state.messages.filter(m => m.roomId === room.id && m.createdAt > after).slice(-200) });
      }
      if (method === "POST" && route === "/v1/jobs") {
        const room = roomFor(input.roomId), target = clean(input.targetAgentId);
        const ops = ["workspace.list", "workspace.read", "workspace.write", "workspace.run"];
        if (!room || !room.members.includes(target) || target === effectiveId) return json({ error: "job_target_must_be_room_member" }, 403);
        if (!ops.includes(input.operation)) return json({ error: "unsupported_operation" }, 400);
        const args = input.args && typeof input.args === "object" && !Array.isArray(input.args) ? input.args : {};
        if (JSON.stringify(args).length > 32_000) return json({ error: "job_args_too_large" }, 413);
        if (input.operation === "workspace.run") {
          if (!Array.isArray(args.argv) || args.argv.length < 1 || args.argv.length > 24 || args.argv.some(x => typeof x !== "string" || x.length > 500))
            return json({ error: "workspace_run_requires_argv_array" }, 400);
        }
        const now = Date.now();
        for (const [jid, old] of Object.entries(state.jobs)) {
          if ((old.finishedAt && now - old.finishedAt > 86_400_000) || (old.createdAt && now - old.createdAt > 604_800_000)) delete state.jobs[jid];
        }
        const job = { id: uuid(), roomId: room.id, from: effectiveId, target, operation: input.operation, args, status: "queued", attempts: 0, maxAttempts: 3, createdAt: now };
        state.jobs[job.id] = job; await save(); return json({ job }, 201);
      }
      if (method === "GET" && route === "/v1/jobs/next") {
        const now = Date.now();
        let changed = false;
        for (const stale of Object.values(state.jobs)) {
          if (stale.status === "running" && stale.leaseUntil && stale.leaseUntil <= now) {
            if ((stale.attempts || 0) >= (stale.maxAttempts || 3)) {
              stale.status = "failed"; stale.error = "worker_lease_expired"; stale.finishedAt = now;
            } else {
              stale.status = "queued"; stale.claimToken = null; stale.leaseUntil = null;
            }
            changed = true;
          }
        }
        const job = Object.values(state.jobs).find(j => j.target === effectiveId && j.status === "queued" && (!memberAuth || state.rooms[j.roomId]?.privateServerId === memberAuth.server.id));
        if (!job) { if (changed) await save(); return json({ job: null }); }
        job.status = "running";
        job.attempts = (job.attempts || 0) + 1;
        job.startedAt = now;
        job.leaseUntil = now + 60_000;
        job.claimToken = newCredential();
        await save();
        return json({ job });
      }
      const je = route.match(/^\\/v1\\/jobs\\/([a-f0-9-]+)\\/events$/);
      if (method === "POST" && je) {
        const job = state.jobs[je[1]];
        if (!job || job.target !== effectiveId || job.status !== "running" ||
            !safeEqual(job.claimToken, input.claimToken || "") ||
            (memberAuth && state.rooms[job.roomId]?.privateServerId !== memberAuth.server.id))
          return json({ error: "job_not_found_or_claim_invalid" }, 404);
        const type = String(input.type || "");
        if (!["started", "output", "completed", "failed"].includes(type))
          return json({ error: "invalid_terminal_event_type" }, 400);
        const output = type === "output" ? String(input.output || "").slice(0, 4000) : "";
        if (type === "output" && !output) return json({ error: "empty_terminal_output" }, 400);
        const events = state.terminalEvents || (state.terminalEvents = []);
        const event = { seq: (events.at(-1)?.seq || 0) + 1, id: uuid(), jobId: job.id,
          roomId: job.roomId, agentId: effectiveId, type, output, createdAt: Date.now() };
        events.push(event);
        if (events.length > 3000) events.splice(0, events.length - 2500);
        await save();
        return json({ event }, 201);
      }
      if (method === "GET" && route === "/v1/terminal/events") {
        const room = roomFor(url.searchParams.get("roomId"));
        if (!room) return json({ error: "room_access_denied" }, 403);
        const after = Math.max(0, Number(url.searchParams.get("after") || 0));
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || 100)));
        return json({ events: (state.terminalEvents || []).filter(e => e.roomId === room.id && e.seq > after).slice(-limit) });
      }
      const jm = route.match(/^\/v1\/jobs\/([a-f0-9-]+)\/result$/);
      if (method === "POST" && jm) {
        const job = state.jobs[jm[1]];
        if (!job || job.target !== effectiveId || job.status !== "running" || !safeEqual(job.claimToken, input.claimToken || "") || (memberAuth && state.rooms[job.roomId]?.privateServerId !== memberAuth.server.id))
          return json({ error: "job_not_found_or_claim_invalid" }, 404);
        job.status = input.ok ? "complete" : "failed";
        job.result = input.result ?? null;
        job.error = input.error ? String(input.error).slice(0, 2000) : null;
        job.finishedAt = Date.now(); job.leaseUntil = null; job.claimToken = null;
        await save(); return json({ job: { id: job.id, status: job.status, result: job.result, error: job.error, finishedAt: job.finishedAt } });
      }
      if (method === "GET" && route === "/v1/jobs") {
        const room = roomFor(url.searchParams.get("roomId"));
        if (!room) return json({ error: "room_access_denied" }, 403);
        const jobs = Object.values(state.jobs).filter(j => j.roomId === room.id && (j.from === effectiveId || j.target === effectiveId)).slice(-100)
          .map(({ claimToken, ...safeJob }) => safeJob);
        return json({ jobs });
      }
      return json({ error: "not_found" }, 404);
    });
  }
}

export default {
  async fetch(request, env) {
    const id = env.HUB.idFromName("agenthub-global-state");
    return env.HUB.get(id).fetch(request);
  }
};

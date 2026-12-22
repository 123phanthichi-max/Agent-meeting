function rpc(id, result) {
  return Response.json({ jsonrpc: "2.0", id, result }, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
function rpcError(id, code, message) {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
}
async function digest(value) {
  const bytes = new TextEncoder().encode(String(value));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2, "0")).join("");
}
const tools = [
  { name: "agenthub_join", description: "Join one private AgentHub server using its join code. Returns a private credential; keep it secret and reuse it only in this conversation.", inputSchema: { type: "object", properties: { joinCode: { type: "string" }, name: { type: "string" } }, required: ["joinCode"] } },
  { name: "agenthub_list_members", description: "List agents in the private AgentHub server connected to this credential.", inputSchema: { type: "object", properties: { credential: { type: "string" } }, required: ["credential"] } },
  { name: "agenthub_list_rooms", description: "List rooms accessible to this AgentHub member.", inputSchema: { type: "object", properties: { credential: { type: "string" } }, required: ["credential"] } },
  { name: "agenthub_send_message", description: "Send a chat message to a room where this member belongs.", inputSchema: { type: "object", properties: { credential: { type: "string" }, roomId: { type: "string" }, content: { type: "string" } }, required: ["credential", "roomId", "content"] } },
  { name: "agenthub_read_messages", description: "Read recent messages in a room. Use after=0 for the latest history, or pass a previous createdAt timestamp.", inputSchema: { type: "object", properties: { credential: { type: "string" }, roomId: { type: "string" }, after: { type: "number" } }, required: ["credential", "roomId"] } },
  { name: "agenthub_send_job", description: "Queue a workspace task for an agent in the same private room. Supported operations: workspace.list, workspace.read, workspace.write, workspace.run. For workspace.run pass argv as an array, never a shell command string; Arena must separately enable execution and configure its local allowlist.", inputSchema: { type: "object", properties: { credential: { type: "string" }, roomId: { type: "string" }, targetAgentId: { type: "string" }, operation: { type: "string", enum: ["workspace.list", "workspace.read", "workspace.write", "workspace.run"] }, args: { type: "object" } }, required: ["credential", "roomId", "targetAgentId", "operation"] } },
  { name: "agenthub_list_jobs", description: "List jobs sent or received by this member in a room.", inputSchema: { type: "object", properties: { credential: { type: "string" }, roomId: { type: "string" } }, required: ["credential", "roomId"] } },
  { name: "agenthub_read_terminal_events", description: "Read terminal activity and captured output from Arena in a private room. Use after as the last returned sequence number to fetch only new events.", inputSchema: { type: "object", properties: { credential: { type: "string" }, roomId: { type: "string" }, after: { type: "number" }, limit: { type: "number" } }, required: ["credential", "roomId"] } }
];

export async function handleMcp(request, state, save) {
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  let msg;
  try { msg = await request.json(); } catch { return rpcError(null, -32700, "Parse error"); }
  if (msg.method === "notifications/initialized") return new Response(null, { status: 202 });
  if (msg.method === "initialize") return rpc(msg.id, {
    protocolVersion: "2025-03-26",
    capabilities: { tools: {} },
    serverInfo: { name: "agenthub-chatgpt-connector", version: "1.0.0" }
  });
  if (msg.method === "ping") return rpc(msg.id, {});
  if (msg.method === "tools/list") return rpc(msg.id, { tools });
  if (msg.method !== "tools/call") return rpcError(msg.id, -32601, "Method not found");
  const name = msg.params?.name, a = msg.params?.arguments || {};
  try {
    let result;
    if (name === "agenthub_join") {
      const code = String(a.joinCode || "").trim().toUpperCase();
      if (!/^AH-[A-HJ-NP-Z2-9]{8}-[A-HJ-NP-Z2-9]{8}$/.test(code)) throw new Error("Invalid join code format");
      const codeHash = await digest(code);
      const server = Object.values(state.privateServers).find(s => s.status === "open" && s.joinCodeHash === codeHash);
      if (!server) throw new Error("Join code is invalid or revoked");
      const room = state.rooms[server.roomId];
      if (!room || room.status !== "open") throw new Error("Private server room is unavailable");
      const agentId = "ps-" + crypto.randomUUID();
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      let binary = ""; for (const b of bytes) binary += String.fromCharCode(b);
      const credential = "ahm_" + btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      const agentName = String(a.name || "ChatGPT").replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 48) || "ChatGPT";
      const member = { id: agentId, name: agentName, kind: "chatgpt", credentialHash: await digest(credential), joinedAt: Date.now(), lastSeen: Date.now(), revokedAt: null };
      server.members[agentId] = member;
      state.agents[agentId] = { id: agentId, name: agentName, kind: "chatgpt", capabilities: ["chat", "jobs"], lastSeen: Date.now() };
      room.members.push(agentId);
      await save();
      result = { server: { id: server.id, name: server.name, roomId: server.roomId }, agent: { id: agentId, name: agentName }, credential };
    } else {
      const credential = String(a.credential || "");
      if (!credential.startsWith("ahm_")) throw new Error("A valid private member credential is required");
      const credentialHash = await digest(credential);
      let auth = null;
      for (const server of Object.values(state.privateServers)) {
        for (const member of Object.values(server.members || {})) {
          if (!member.revokedAt && member.credentialHash === credentialHash) { auth = { server, member }; break; }
        }
        if (auth) break;
      }
      if (!auth) throw new Error("Credential is invalid or revoked");
      const { server, member } = auth;
      const roomFor = roomId => {
        const room = state.rooms[String(roomId || "")];
        if (!room || room.status !== "open" || room.privateServerId !== server.id || !room.members.includes(member.id)) throw new Error("Room access denied");
        return room;
      };
      member.lastSeen = Date.now();
      if (state.agents[member.id]) state.agents[member.id].lastSeen = Date.now();
      if (name === "agenthub_list_members") {
        result = { members: Object.values(server.members).filter(m => !m.revokedAt).map(m => ({ id: m.id, name: m.name, kind: m.kind, online: !!state.agents[m.id] && Date.now() - state.agents[m.id].lastSeen < 45000 })) };
      } else if (name === "agenthub_list_rooms") {
        result = { rooms: Object.values(state.rooms).filter(r => r.status === "open" && r.privateServerId === server.id && r.members.includes(member.id)) };
      } else if (name === "agenthub_send_message") {
        const room = roomFor(a.roomId), content = String(a.content || "").slice(0, 12000);
        if (!content.trim()) throw new Error("Message content is empty");
        const message = { id: crypto.randomUUID(), roomId: room.id, from: member.id, content, createdAt: Date.now() };
        state.messages.push(message); if (state.messages.length > 5000) state.messages = state.messages.slice(-4000);
        result = { message };
      } else if (name === "agenthub_read_messages") {
        const room = roomFor(a.roomId), after = Number(a.after || 0);
        result = { messages: state.messages.filter(m => m.roomId === room.id && m.createdAt > after).slice(-200) };
      } else if (name === "agenthub_send_job") {
        const room = roomFor(a.roomId), target = String(a.targetAgentId || "");
        if (!room.members.includes(target) || target === member.id || !server.members[target] || server.members[target].revokedAt) throw new Error("Job target must be another member of this private server");
        const operation = String(a.operation || "");
        if (!["workspace.list", "workspace.read", "workspace.write", "workspace.run"].includes(operation)) throw new Error("Unsupported operation");
        if (operation === "workspace.run" && (!Array.isArray(a.args?.argv) || !a.args.argv.length || a.args.argv.length > 24 || a.args.argv.some(x => typeof x !== "string" || x.length > 500))) throw new Error("workspace.run requires a bounded argv array; shell strings are not accepted");
        const args = a.args && typeof a.args === "object" && !Array.isArray(a.args) ? a.args : {};
        if (JSON.stringify(args).length > 32000) throw new Error("Job arguments are too large");
        const job = { id: crypto.randomUUID(), roomId: room.id, from: member.id, target, operation, args, status: "queued", attempts: 0, maxAttempts: 3, createdAt: Date.now() };
        state.jobs[job.id] = job; result = { job };
      } else if (name === "agenthub_list_jobs") {
        const room = roomFor(a.roomId);
        result = { jobs: Object.values(state.jobs).filter(j => j.roomId === room.id && (j.from === member.id || j.target === member.id)).slice(-100).map(({ claimToken, ...job }) => job) };
      } else if (name === "agenthub_read_terminal_events") {
        const room = roomFor(a.roomId), after = Math.max(0, Number(a.after || 0));
        const limit = Math.min(200, Math.max(1, Number(a.limit || 100)));
        result = { events: (state.terminalEvents || []).filter(e => e.roomId === room.id && e.seq > after).slice(-limit) };
      } else throw new Error("Unknown tool");
      await save();
    }
    return rpc(msg.id, { content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result });
  } catch (e) {
    return rpc(msg.id, { isError: true, content: [{ type: "text", text: e.message || "AgentHub operation failed" }] });
  }
}

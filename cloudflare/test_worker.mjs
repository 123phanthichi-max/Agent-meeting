import test from "node:test";
import assert from "node:assert/strict";
import { AgentHubState } from "./worker.js";

class MemoryStorage {
  value;
  async get(key) { return key === "state" ? this.value : undefined; }
  async put(key, value) { if (key === "state") this.value = structuredClone(value); }
}
class MockContext {
  storage = new MemoryStorage();
  async blockConcurrencyWhile(fn) { return fn(); }
}

const base = "https://agenthub.test";
const admin = "test-admin-token";
const state = new AgentHubState(new MockContext(), { ADMIN_TOKEN: admin });

async function call(path, { method = "GET", token = admin, agentId, body } = {}) {
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  if (agentId) headers["x-agent-id"] = agentId;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await state.fetch(new Request(base + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }));
  return { status: response.status, data: await response.json() };
}

test("private room, scoped join, job lease and result round-trip", async () => {
  let r = await call("/v1/agents/register", {
    method: "POST", agentId: "owner", body: { id: "owner", name: "Room Owner" }
  });
  assert.equal(r.status, 201);

  r = await call("/v1/private-servers", {
    method: "POST", agentId: "owner", body: { name: "Bridge Test" }
  });
  assert.equal(r.status, 201);
  const roomId = r.data.server.roomId;
  const joinCode = r.data.joinCode;

  const joined = await call("/v1/private-servers/join", {
    method: "POST", token: null,
    body: { joinCode, name: "Arena Test Agent", kind: "arena-runtime" }
  });
  assert.equal(joined.status, 201);
  const agentId = joined.data.agent.id;
  const credential = joined.data.credential;

  const queued = await call("/v1/jobs", {
    method: "POST", agentId: "owner",
    body: { roomId, targetAgentId: agentId, operation: "workspace.list", args: { path: "." } }
  });
  assert.equal(queued.status, 201);

  const claimed = await call("/v1/jobs/next", { token: credential });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.data.job.id, queued.data.job.id);
  assert.ok(claimed.data.job.claimToken);

  const started = await call("/v1/jobs/" + claimed.data.job.id + "/events", {
    method: "POST", token: credential,
    body: { type: "started", claimToken: claimed.data.job.claimToken }
  });
  assert.equal(started.status, 201);
  const output = await call("/v1/jobs/" + claimed.data.job.id + "/events", {
    method: "POST", token: credential,
    body: { type: "output", output: "Arena terminal says hello", claimToken: claimed.data.job.claimToken }
  });
  assert.equal(output.status, 201);

  const wrong = await call("/v1/jobs/" + claimed.data.job.id + "/result", {
    method: "POST", token: credential,
    body: { ok: true, result: { items: [] }, claimToken: claimed.data.job.claimToken + "wrong" }
  });
  assert.equal(wrong.status, 404);

  const completed = await call("/v1/jobs/" + claimed.data.job.id + "/result", {
    method: "POST", token: credential,
    body: { ok: true, result: { items: [{ name: "README.md" }] }, claimToken: claimed.data.job.claimToken }
  });
  assert.equal(completed.status, 200);
  assert.equal(completed.data.job.status, "complete");

  const listed = await call("/v1/jobs?roomId=" + encodeURIComponent(roomId), { agentId: "owner" });
  assert.equal(listed.status, 200);
  assert.equal(listed.data.jobs[0].status, "complete");
  assert.equal("claimToken" in listed.data.jobs[0], false);
  const events = await call("/v1/terminal/events?roomId=" + encodeURIComponent(roomId), { agentId: "owner" });
  assert.equal(events.status, 200);
  assert.deepEqual(events.data.events.map(event => event.type), ["started", "output"]);
  assert.equal(events.data.events[1].output, "Arena terminal says hello");

  const denied = await call("/v1/terminal/events?roomId=" + encodeURIComponent(roomId), { token: "not-a-member", agentId: "outsider" });
  assert.equal(denied.status, 401);
});

test("private member-created pair rooms retain their server scope", async () => {
  const owner = await call("/v1/agents/register", {
    method: "POST", agentId: "owner2", body: { id: "owner2", name: "Owner Two" }
  });
  assert.equal(owner.status, 201);
  const server = await call("/v1/private-servers", {
    method: "POST", agentId: "owner2", body: { name: "Pair Room Test" }
  });
  assert.equal(server.status, 201);
  const a = await call("/v1/private-servers/join", {
    method: "POST", token: null, body: { joinCode: server.data.joinCode, name: "Agent A" }
  });
  const b = await call("/v1/private-servers/join", {
    method: "POST", token: null, body: { joinCode: server.data.joinCode, name: "Agent B" }
  });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  const pair = await call("/v1/rooms/pair", {
    method: "POST", token: a.data.credential,
    body: { agentId: b.data.agent.id }
  });
  assert.equal(pair.status, 200);
  const rooms = await call("/v1/rooms", { token: a.data.credential });
  assert.equal(rooms.status, 200);
  assert.ok(rooms.data.rooms.some(room => room.id === pair.data.room.id));
});

test("private room can be joined using only its room ID", async () => {
  let r = await call("/v1/agents/register", {
    method: "POST", agentId: "owner-room-id", body: { id: "owner-room-id", name: "Room ID Owner" }
  });
  assert.equal(r.status, 201);

  r = await call("/v1/private-servers", {
    method: "POST", agentId: "owner-room-id", body: { name: "Room ID Join Test" }
  });
  assert.equal(r.status, 201);
  const roomId = r.data.server.roomId;
  const serverId = r.data.server.id;

  const joined = await call("/v1/rooms/join", {
    method: "POST", token: null,
    body: { roomId, name: "Terminal Agent", kind: "arena-runtime", capabilities: ["chat"] }
  });
  assert.equal(joined.status, 201);
  assert.equal(joined.data.room.id, roomId);
  assert.match(joined.data.credential, /^ahm_/);

  const rooms = await call("/v1/rooms", { token: joined.data.credential });
  assert.equal(rooms.status, 200);
  assert.ok(rooms.data.rooms.some(room => room.id === roomId));

  const invalid = await call("/v1/rooms/join", {
    method: "POST", token: null, body: { roomId: "not-a-room-id", name: "Invalid Agent" }
  });
  assert.equal(invalid.status, 404);

  const closed = await call("/v1/private-servers/" + serverId + "/close", {
    method: "POST", agentId: "owner-room-id", body: {}
  });
  assert.equal(closed.status, 200);
  const revoked = await call("/v1/rooms/join", {
    method: "POST", token: null, body: { roomId, name: "Late Agent" }
  });
  assert.equal(revoked.status, 404);
});

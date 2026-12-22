import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("private room can be joined using only its room ID", async (t) => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "agent-meeting-"));
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const token = "test-bridge-token-that-is-long-enough";
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [new URL("../src/server.js", import.meta.url).pathname], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", BRIDGE_TOKEN: token, DATA_DIR: dataDir, SERVER_WORKSPACE_ROOT: path.join(dataDir, "workspace"), SERVER_TERMINAL_ENABLED: "false" },
    stdio: ["ignore", "ignore", "pipe"]
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    await rm(dataDir, { recursive: true, force: true });
  });

  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch(base + "/health");
      if (response.ok) { ready = true; break; }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(ready, true, "relay should start");

  const adminHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json", "x-agent-id": "room-owner" };
  const registered = await fetch(base + "/v1/agents/register", { method: "POST", headers: adminHeaders, body: JSON.stringify({ id: "room-owner", name: "Room Owner", kind: "test" }) });
  assert.equal(registered.status, 201);

  const created = await fetch(base + "/v1/private-servers", { method: "POST", headers: adminHeaders, body: JSON.stringify({ name: "Terminal Join Test" }) });
  assert.equal(created.status, 201);
  const { server: roomServer } = await created.json();

  const joined = await fetch(base + "/v1/rooms/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ roomId: roomServer.roomId, name: "Terminal Agent", kind: "test", capabilities: ["chat"] }) });
  assert.equal(joined.status, 201);
  const payload = await joined.json();
  assert.equal(payload.room.id, roomServer.roomId);
  assert.ok(payload.agent.id);
  assert.match(payload.credential, /^ahm_/);

  const memberHeaders = { authorization: `Bearer ${payload.credential}`, "content-type": "application/json", "x-agent-id": payload.agent.id };
  const rooms = await fetch(base + "/v1/rooms", { headers: memberHeaders });
  assert.equal(rooms.status, 200);
  const roomList = await rooms.json();
  assert.ok(roomList.rooms.some((room) => room.id === roomServer.roomId));

  const invalid = await fetch(base + "/v1/rooms/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ roomId: "not-a-room-id", name: "Intruder" }) });
  assert.equal(invalid.status, 404);

  const closed = await fetch(base + `/v1/private-servers/${roomServer.id}/close`, { method: "POST", headers: adminHeaders, body: "{}" });
  assert.equal(closed.status, 200);
  const revoked = await fetch(base + "/v1/rooms/join", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ roomId: roomServer.roomId, name: "Late Agent" }) });
  assert.equal(revoked.status, 404);
});

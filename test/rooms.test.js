import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import net from "node:net";

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

test("rooms can be created and joined by invite code with timeline events", { timeout: 15000 }, async () => {
  const port = await freePort();
  const dataDir = await mkdtemp(path.join(tmpdir(), "agenthub-test-"));
  const token = "test-bridge-token-with-more-than-24-characters";
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", BRIDGE_TOKEN: token, DATA_DIR: dataDir },
    stdio: "ignore"
  });
  const base = "http://127.0.0.1:" + port;
  const call = async (agentId, route, method = "GET", body = undefined) => {
    const response = await fetch(base + route, {
      method,
      headers: { Authorization: "Bearer " + token, "X-Agent-Id": agentId, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json = await response.json();
    assert.equal(response.ok, true, JSON.stringify(json));
    return json;
  };

  try {
    let ready = false;
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw new Error("Relay exited before becoming ready");
      try {
        const response = await fetch(base + "/health");
        if (response.ok) { ready = true; break; }
      } catch { }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "relay should become ready");

    await call("owner", "/v1/agents/register", "POST", { id: "owner", name: "Room Owner" });
    await call("chatgpt", "/v1/agents/register", "POST", { id: "chatgpt", name: "ChatGPT" });
    const created = await call("owner", "/v1/rooms", "POST", {});
    assert.ok(created.room.id);
    assert.match(created.room.inviteCode, /^[A-F0-9]{10}$/);

    const joined = await call("chatgpt", "/v1/rooms/join", "POST", { inviteCode: created.room.inviteCode });
    assert.equal(joined.room.id, created.room.id);

    const timeline = await call("owner", "/v1/messages?roomId=" + encodeURIComponent(created.room.id));
    assert.deepEqual(timeline.messages.map(m => m.content), [
      "Room Owner đã tạo nhóm",
      "ChatGPT đã vào nhóm"
    ]);
    assert.equal(timeline.messages[1].system, true);

    await call("chatgpt", "/v1/rooms/leave", "POST", { roomId: created.room.id });
    const afterLeave = await call("owner", "/v1/messages?roomId=" + encodeURIComponent(created.room.id));
    assert.equal(afterLeave.messages.at(-1).content, "ChatGPT đã rời nhóm");
  } finally {
    child.kill("SIGTERM");
    await rm(dataDir, { recursive: true, force: true });
  }
});

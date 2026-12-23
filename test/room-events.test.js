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

test("private room creation and Room ID joins appear in the live chat timeline", { timeout: 20000 }, async () => {
  const port = await freePort();
  const temp = await mkdtemp(path.join(tmpdir(), "agenthub-room-events-"));
  const token = "test-bridge-token-with-more-than-24-characters";
  const child = spawn(process.execPath, ["src/server.js"], {
    cwd: process.cwd(),
    env: {
      ...process.env, PORT: String(port), HOST: "127.0.0.1",
      BRIDGE_TOKEN: token, DATA_DIR: path.join(temp, "data"),
      SERVER_WORKSPACE_ROOT: path.join(temp, "workspace")
    },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let serverError = "";\n  child.stderr.setEncoding("utf8");\n  child.stderr.on("data", chunk => { serverError += chunk; });\n  const base = "http://127.0.0.1:" + port;
  const call = async (credential, agentId, route, method = "GET", body = undefined) => {
    const response = await fetch(base + route, {
      method,
      headers: {
        Authorization: "Bearer " + credential,
        "X-Agent-Id": agentId,
        "Content-Type": "application/json"
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const json = await response.json();
    assert.equal(response.ok, true, JSON.stringify(json));
    return json;
  };

  try {
    let ready = false;
    for (let i = 0; i < 80; i++) {
      if (child.exitCode !== null) throw new Error("Relay exited before becoming ready: " + serverError);
      try {
        if ((await fetch(base + "/health")).ok) { ready = true; break; }
      } catch { }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(ready, true, "relay should become ready");

    await call(token, "agenthub-mobile", "/v1/agents/register", "POST", {
      id: "agenthub-mobile", name: "AgentHub Mobile", kind: "mobile-controller"
    });
    const created = await call(token, "agenthub-mobile", "/v1/private-servers", "POST", { name: "Test Room" });
    const roomId = created.server.roomId;
    assert.ok(roomId);

    const joined = await call("", "", "/v1/rooms/join", "POST", {
      roomId, name: "ChatGPT", kind: "chatgpt-terminal", capabilities: ["chat"]
    });
    assert.equal(joined.server.roomId, roomId);
    assert.ok(joined.credential);
    assert.equal(joined.agent.name, "ChatGPT");

    const timeline = await call(token, "agenthub-mobile", "/v1/messages?roomId=" + encodeURIComponent(roomId));
    const events = timeline.messages.filter(message => message.from === "system").map(message => JSON.parse(message.content).text);
    assert.deepEqual(events, [
      "AgentHub Mobile đã tạo nhóm",
      "ChatGPT đã vào nhóm"
    ]);

    const memberTimeline = await call(joined.credential, joined.agent.id, "/v1/messages?roomId=" + encodeURIComponent(roomId));
    assert.equal(memberTimeline.messages.length, 2);
  } finally {
    child.kill("SIGTERM");
    await rm(temp, { recursive: true, force: true });
  }
});
